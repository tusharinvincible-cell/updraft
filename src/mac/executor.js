'use strict';

// Carries out each step on the Mac, using only tools that ship with macOS:
// screencapture and sips (screenshots), osascript with JavaScript for
// Automation (pointer and keyboard through CoreGraphics and System Events),
// open, and zsh. If `cliclick` is installed (brew install cliclick) it is used
// for pointer actions instead.

const { execFile } = require('child_process');
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const { resizedSize, imageToScreen } = require('./geometry');

const MAX_OUTPUT = 20000;

function run(cmd, args, { input, timeout = 60000, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { timeout, cwd, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err && err.killed) return reject(new Error(`${cmd} timed out`));
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout), stderr: String(stderr) });
    });
    if (input !== undefined) {
      child.stdin.write(input);
      child.stdin.end();
    }
  });
}

async function mustRun(cmd, args, opts) {
  const r = await run(cmd, args, opts);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || `${cmd} failed`).trim().slice(0, 1000));
  return r.stdout;
}

function truncate(s) {
  return s.length > MAX_OUTPUT ? `${s.slice(0, MAX_OUTPUT)}\n…(${s.length - MAX_OUTPUT} more characters cut)` : s;
}

function expandHome(p) {
  if (typeof p !== 'string' || !p) throw new Error('A path is needed.');
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return path.resolve(os.homedir(), p);
}

// JXA snippets. Values always travel as argv, never pasted into the script.
const JXA_SCREEN = `
ObjC.import('AppKit');
function run() {
  // Index 0 is the display with the menu bar, which is what screencapture -m captures
  // and where global pointer coordinates start.
  const f = $.NSScreen.screens.objectAtIndex(0).frame;
  const m = $.NSEvent.mouseLocation;
  return JSON.stringify({ w: f.size.width, h: f.size.height, mx: m.x, my: f.size.height - m.y });
}`;

const JXA_MOUSE = `
ObjC.import('Cocoa');
function post(type, x, y, button, clicks) {
  const e = $.CGEventCreateMouseEvent(null, type, $.CGPointMake(x, y), button);
  if (clicks > 1) $.CGEventSetIntegerValueField(e, 1, clicks);
  $.CGEventPost(0, e);
}
function sleep(s) { delay(s); }
function run(argv) {
  const action = argv[0];
  const x = Number(argv[1]), y = Number(argv[2]);
  if (action === 'move') { post(5, x, y, 0, 1); return 'ok'; }
  if (action === 'click') {
    const right = argv[3] === 'right';
    const count = Math.max(1, Math.min(3, Number(argv[4]) || 1));
    const down = right ? 3 : 1, up = right ? 4 : 2, btn = right ? 1 : 0;
    post(5, x, y, btn, 1); sleep(0.05);
    for (let i = 1; i <= count; i++) { post(down, x, y, btn, i); post(up, x, y, btn, i); }
    return 'ok';
  }
  if (action === 'drag') {
    const x2 = Number(argv[3]), y2 = Number(argv[4]);
    post(5, x, y, 0, 1); sleep(0.05);
    post(1, x, y, 0, 1);
    const n = 20;
    for (let i = 1; i <= n; i++) { post(6, x + (x2 - x) * i / n, y + (y2 - y) * i / n, 0, 1); sleep(0.01); }
    post(2, x2, y2, 0, 1);
    return 'ok';
  }
  if (action === 'scroll') {
    const dy = Number(argv[3]) || 0, dx = Number(argv[4]) || 0;
    post(5, x, y, 0, 1); sleep(0.05);
    const e = $.CGEventCreateScrollWheelEvent2(null, 1, 2, -dy, -dx, 0);
    $.CGEventPost(0, e);
    return 'ok';
  }
  throw new Error('unknown mouse action ' + action);
}`;

const JXA_SCREEN_INFO = `
function run() {
  const se = Application('System Events');
  const out = {};
  try {
    const front = se.processes.whose({ frontmost: true })[0];
    out.frontmostApp = front.name();
    try { out.windows = front.windows.name(); } catch (e) { out.windows = []; }
  } catch (e) { out.frontmostApp = 'unknown'; }
  try { out.runningApps = se.processes.whose({ backgroundOnly: false }).name(); } catch (e) {}
  return JSON.stringify(out);
}`;

const AS_KEYSTROKE = [
  'on run argv',
  'tell application "System Events" to keystroke (item 1 of argv)',
  'end run',
];

const KEY_CODES = {
  return: 36, enter: 76, tab: 48, space: 49, delete: 51, backspace: 51, escape: 53, esc: 53,
  forwarddelete: 117, left: 123, right: 124, down: 125, up: 126, home: 115, end: 119,
  pageup: 116, pagedown: 121,
  f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97, f7: 98, f8: 100, f9: 101, f10: 109, f11: 103, f12: 111,
};
const MODIFIERS = {
  cmd: 'command down', command: 'command down', shift: 'shift down', option: 'option down',
  alt: 'option down', opt: 'option down', ctrl: 'control down', control: 'control down',
};

/** Turn "cmd+shift+4" into an AppleScript line. Exported for tests. */
function keysToAppleScript(keys) {
  const parts = String(keys).toLowerCase().split('+').map((s) => s.trim()).filter(Boolean);
  if (!parts.length) throw new Error('No key given.');
  const key = parts.pop();
  const mods = parts.map((m) => {
    if (!MODIFIERS[m]) throw new Error(`Unknown modifier "${m}".`);
    return MODIFIERS[m];
  });
  const using = mods.length ? ` using {${[...new Set(mods)].join(', ')}}` : '';
  let action;
  if (KEY_CODES[key] !== undefined) action = `key code ${KEY_CODES[key]}`;
  else if (key.length === 1) action = `keystroke ${JSON.stringify(key)}`;
  else throw new Error(`Unknown key "${key}".`);
  return `tell application "System Events" to ${action}${using}`;
}

class MacExecutor {
  /**
   * @param {object} [hooks]
   * @param {() => Promise<void>} [hooks.hideUi] hide this app's own windows (before screenshots and clicks)
   * @param {() => Promise<void>} [hooks.showUi] bring them back
   * @param {(p:{x:number,y:number,kind:string}) => void} [hooks.showPointer]
   * @param {(p:string) => Promise<void>} [hooks.trashItem] Electron shell.trashItem
   */
  constructor(hooks = {}) {
    this.hooks = hooks;
    this.lastImage = null; // {width,height} of the latest screenshot sent to the model
    this.lastPointer = null; // where we last left the pointer, in screen points
    this.hasCliclick = null;
  }

  async screen() {
    const out = await mustRun('osascript', ['-l', 'JavaScript', '-e', JXA_SCREEN]);
    const s = JSON.parse(out);
    return { width: s.w, height: s.h, mouse: { x: s.mx, y: s.my } };
  }

  /** True if the user moved the pointer since our last pointer action. */
  async userTookOver() {
    if (!this.lastPointer) return false;
    try {
      const { mouse } = await this.screen();
      return Math.hypot(mouse.x - this.lastPointer.x, mouse.y - this.lastPointer.y) > 8;
    } catch {
      return false;
    }
  }

  async cliclick() {
    if (this.hasCliclick === null) {
      const r = await run('/bin/zsh', ['-lc', 'command -v cliclick']);
      this.hasCliclick = r.code === 0 ? r.stdout.trim() : false;
    }
    return this.hasCliclick;
  }

  toScreenPoint(x, y, screen) {
    if (!this.lastImage) throw new Error('Take a screenshot first so I know where things are.');
    return imageToScreen(x, y, this.lastImage, screen);
  }

  async withUiHidden(fn) {
    if (this.hooks.hideUi) await this.hooks.hideUi();
    try {
      return await fn();
    } finally {
      if (this.hooks.showUi) await this.hooks.showUi();
    }
  }

  async pointer(action, input) {
    const out = await this.withUiHidden(() => this.pointerNow(action, input));
    // Draw a short-lived ring where we acted, so the user can follow along.
    if (this.hooks.showPointer && this.lastPointer) this.hooks.showPointer({ ...this.lastPointer, kind: action });
    return out;
  }

  async pointerNow(action, input) {
    const screen = await this.screen();
    const cli = await this.cliclick();
    if (action === 'drag') {
      const a = this.toScreenPoint(input.from_x, input.from_y, screen);
      const b = this.toScreenPoint(input.to_x, input.to_y, screen);
      if (cli) await mustRun(cli, [`dd:${a.x},${a.y}`, `dm:${b.x},${b.y}`, `du:${b.x},${b.y}`]);
      else await mustRun('osascript', ['-l', 'JavaScript', '-e', JXA_MOUSE, 'drag', a.x, a.y, b.x, b.y].map(String));
      this.lastPointer = b;
      return `Dragged to ${input.to_x}, ${input.to_y}.`;
    }
    const p = this.toScreenPoint(input.x, input.y, screen);
    if (action === 'move') {
      if (cli) await mustRun(cli, [`m:${p.x},${p.y}`]);
      else await mustRun('osascript', ['-l', 'JavaScript', '-e', JXA_MOUSE, 'move', p.x, p.y].map(String));
    } else if (action === 'click') {
      const count = Number(input.count) === 2 ? 2 : 1;
      const right = input.button === 'right';
      if (cli && !(right && count > 1)) {
        const verb = right ? 'rc' : count === 2 ? 'dc' : 'c';
        await mustRun(cli, [`${verb}:${p.x},${p.y}`]);
      } else {
        await mustRun('osascript', ['-l', 'JavaScript', '-e', JXA_MOUSE, 'click', p.x, p.y, right ? 'right' : 'left', count].map(String));
      }
    } else if (action === 'scroll') {
      await mustRun('osascript', ['-l', 'JavaScript', '-e', JXA_MOUSE, 'scroll', p.x, p.y, input.dy || 0, input.dx || 0].map(String));
    }
    this.lastPointer = p;
    return 'ok';
  }

  async screenshot() {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'updraft-'));
    const raw = path.join(dir, 'raw.png');
    const small = path.join(dir, 'shot.png');
    try {
      await this.withUiHidden(() => mustRun('screencapture', ['-x', '-m', '-t', 'png', raw]));
      if (!fs.existsSync(raw)) {
        throw new Error('The screenshot was empty. Allow Screen Recording for this app in System Settings > Privacy & Security.');
      }
      const info = await mustRun('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', raw]);
      const w = Number((info.match(/pixelWidth:\s*(\d+)/) || [])[1]);
      const h = Number((info.match(/pixelHeight:\s*(\d+)/) || [])[1]);
      if (!w || !h) throw new Error('Could not read the screenshot size.');
      const target = resizedSize(w, h);
      await mustRun('sips', ['-z', String(target.height), String(target.width), raw, '--out', small]);
      const data = await fsp.readFile(small);
      this.lastImage = target;
      return { image: data.toString('base64'), text: `Screenshot ${target.width}x${target.height}.` };
    } finally {
      fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async typeText(text) {
    const s = String(text);
    const plainAscii = /^[\x20-\x7e\n\t]*$/.test(s);
    if (plainAscii && s.length <= 300) {
      await mustRun('osascript', [...AS_KEYSTROKE.flatMap((l) => ['-e', l]), s]);
      return `Typed ${s.length} characters.`;
    }
    // Long or non-ASCII text: paste it, then put the old clipboard back.
    const old = await run('pbpaste', []);
    await mustRun('pbcopy', [], { input: s });
    await mustRun('osascript', ['-e', keysToAppleScript('cmd+v')]);
    await new Promise((r) => setTimeout(r, 400));
    await run('pbcopy', [], { input: old.stdout });
    return `Pasted ${s.length} characters.`;
  }

  async run(tool, input = {}) {
    switch (tool) {
      case 'screenshot':
        return this.screenshot();
      case 'get_screen_info': {
        const out = await mustRun('osascript', ['-l', 'JavaScript', '-e', JXA_SCREEN_INFO]);
        const info = JSON.parse(out);
        if (this.lastImage) info.screenshotSize = this.lastImage;
        return { text: JSON.stringify(info) };
      }
      case 'mouse_move':
        return { text: await this.pointer('move', input) };
      case 'click':
        return { text: await this.pointer('click', input) };
      case 'drag':
        return { text: await this.pointer('drag', input) };
      case 'scroll':
        return { text: await this.pointer('scroll', input) };
      case 'type_text':
        return { text: await this.typeText(input.text) };
      case 'press_keys':
        await mustRun('osascript', ['-e', keysToAppleScript(input.keys)]);
        return { text: `Pressed ${input.keys}.` };
      case 'open_app':
        await mustRun('open', ['-a', String(input.name)]);
        await new Promise((r) => setTimeout(r, 800));
        return { text: `Opened ${input.name}.` };
      case 'open_url': {
        const url = String(input.url);
        if (!/^https?:\/\//i.test(url)) throw new Error('Only http and https links can be opened.');
        await mustRun('open', [url]);
        return { text: 'Opened the link.' };
      }
      case 'run_shell': {
        const r = await run('/bin/zsh', ['-lc', String(input.command)], { cwd: os.homedir(), timeout: 120000 });
        const out = [r.stdout, r.stderr && `stderr:\n${r.stderr}`].filter(Boolean).join('\n');
        return { text: truncate(`exit code ${r.code}\n${out}`) };
      }
      case 'run_applescript': {
        const r = await run('osascript', ['-'], { input: String(input.script), timeout: 120000 });
        if (r.code !== 0) throw new Error(r.stderr.trim() || 'AppleScript failed.');
        return { text: truncate(r.stdout.trim() || 'ok') };
      }
      case 'list_directory': {
        const p = expandHome(input.path);
        const entries = await fsp.readdir(p, { withFileTypes: true });
        const lines = entries.slice(0, 500).map((e) => `${e.isDirectory() ? '[dir] ' : ''}${e.name}`);
        if (entries.length > 500) lines.push(`…and ${entries.length - 500} more`);
        return { text: `${p}\n${lines.join('\n')}` };
      }
      case 'read_file': {
        const p = expandHome(input.path);
        const fh = await fsp.open(p, 'r');
        try {
          const buf = Buffer.alloc(200 * 1024);
          const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
          const slice = buf.subarray(0, bytesRead);
          if (slice.includes(0)) throw new Error('This looks like a binary file, not text.');
          return { text: slice.toString('utf8') };
        } finally {
          await fh.close();
        }
      }
      case 'write_file': {
        const p = expandHome(input.path);
        await fsp.mkdir(path.dirname(p), { recursive: true });
        await fsp.writeFile(p, String(input.content), 'utf8');
        return { text: `Saved ${p}.` };
      }
      case 'move_to_trash': {
        const p = expandHome(input.path);
        if (!fs.existsSync(p)) throw new Error(`${p} does not exist.`);
        if (this.hooks.trashItem) await this.hooks.trashItem(p);
        else await mustRun('osascript', ['-e', 'on run argv', '-e', 'tell application "Finder" to delete (POSIX file (item 1 of argv) as alias)', '-e', 'end run', p]);
        return { text: `Moved ${p} to the Trash.` };
      }
      case 'wait': {
        const s = Math.min(Math.max(Number(input.seconds) || 1, 0), 30);
        await new Promise((r) => setTimeout(r, s * 1000));
        return { text: `Waited ${s} seconds.` };
      }
      default:
        throw new Error(`Unknown tool ${tool}.`);
    }
  }
}

module.exports = { MacExecutor, keysToAppleScript, expandHome };
