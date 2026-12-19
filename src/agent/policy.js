'use strict';

// Decides, for every action the AI wants to take, whether it runs on its own,
// waits for the user's approval, or is refused outright.
//
// Modes:
//   careful   - asks before anything that changes something (clicks and typing too)
//   balanced  - (default) runs looking, clicking and typing on its own; asks before
//               shell commands, scripts, file changes and anything the AI marks
//               as consequential (sending, buying, deleting, submitting)
//   autopilot - runs everything except blocked actions, and still asks before
//               actions the AI marks as consequential

const READ_ONLY_TOOLS = new Set([
  'screenshot',
  'get_screen_info',
  'list_directory',
  'read_file',
  'wait',
  'ask_user',
  'finish',
]);

const UI_TOOLS = new Set([
  'mouse_move',
  'click',
  'drag',
  'scroll',
  'type_text',
  'press_keys',
  'open_app',
  'open_url',
]);

const CHANGE_TOOLS = new Set(['run_shell', 'run_applescript', 'write_file', 'move_to_trash']);

// Shell commands that only look at things. Anything piped, redirected or chained
// is not treated as read-only.
const SAFE_SHELL = /^\s*(ls|pwd|whoami|date|cal|uptime|df|du|cat|head|tail|wc|grep|rg|find|mdfind|which|file|stat|echo|sw_vers|uname|ps|top -l 1|defaults read|system_profiler|pmset -g|git status|git log|git diff|git branch|brew list|node -v|python3 --version)\b/;
const SHELL_CHAINING = /[;&|`<>]|\$\(/;

const BLOCKED_SHELL = [
  /\bsudo\b/,
  /\brm\s+(-[a-zA-Z]*[rf][a-zA-Z]*\s+)+(\/|~|\$HOME)\s*($|[;&|])/,
  /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f?[a-zA-Z]*\s+\/(System|Library|Applications|Users|usr|bin|etc|private)\b/,
  /\bmkfs\b/,
  /\bdiskutil\s+(erase|zero|secureErase|partition|apfs\s+delete)/i,
  /\bdd\s+if=/,
  /:\(\)\s*\{\s*:\|:&\s*\};:/,
  /\bcsrutil\b/,
  /\b(curl|wget)\b[^|]*\|\s*(sh|bash|zsh|python3?)\b/,
  /\bspctl\s+--master-disable\b/,
  /\blaunchctl\s+(load|bootstrap)\b/,
  /\bsecurity\s+(dump-keychain|find-generic-password|find-internet-password)\b/,
  /\bchmod\s+-R\s+777\s+\//,
  /\bshutdown\b|\breboot\b|\bhalt\b/,
];

const BLOCKED_PATH_PREFIXES = ['/System', '/usr', '/bin', '/sbin', '/private', '/Library', '/etc'];

const MODES = ['careful', 'balanced', 'autopilot'];

function isBlockedShell(command) {
  return BLOCKED_SHELL.some((re) => re.test(command));
}

function isSafeShell(command) {
  return SAFE_SHELL.test(command) && !SHELL_CHAINING.test(command);
}

function touchesSystemPath(p) {
  if (typeof p !== 'string') return false;
  return BLOCKED_PATH_PREFIXES.some((prefix) => p === prefix || p.startsWith(prefix + '/'));
}

/**
 * @param {string} tool
 * @param {object} input
 * @param {string} mode one of MODES
 * @param {{alwaysAllowed?: Set<string>}} [session]
 * @returns {{decision: 'auto'|'confirm'|'block', reason: string}}
 */
function classify(tool, input = {}, mode = 'balanced', session = {}) {
  if (!MODES.includes(mode)) mode = 'balanced';

  if (tool === 'run_shell' && isBlockedShell(String(input.command || ''))) {
    return { decision: 'block', reason: 'This command could damage the system, so it is never run.' };
  }
  if ((tool === 'write_file' || tool === 'move_to_trash') && touchesSystemPath(input.path)) {
    return { decision: 'block', reason: 'System folders are off limits.' };
  }
  if (tool === 'open_url' && !/^https?:\/\//i.test(String(input.url || ''))) {
    return { decision: 'block', reason: 'Only http and https links can be opened.' };
  }

  if (READ_ONLY_TOOLS.has(tool)) return { decision: 'auto', reason: 'Only looks, changes nothing.' };

  // The AI marks actions that send, buy, submit, post or delete. Those always wait.
  if (input.consequential === true) {
    return { decision: 'confirm', reason: 'This step sends, buys, submits or deletes something.' };
  }

  const alwaysAllowed = session.alwaysAllowed || new Set();
  if (alwaysAllowed.has(tool)) return { decision: 'auto', reason: 'You allowed this kind of step for this task.' };

  if (mode === 'autopilot') return { decision: 'auto', reason: 'Autopilot mode.' };

  if (UI_TOOLS.has(tool)) {
    if (mode === 'careful') return { decision: 'confirm', reason: 'Careful mode asks before every click and keystroke.' };
    return { decision: 'auto', reason: 'Ordinary pointer and keyboard step.' };
  }

  if (tool === 'run_shell' && isSafeShell(String(input.command || '')) && mode === 'balanced') {
    return { decision: 'auto', reason: 'Read-only command.' };
  }

  if (CHANGE_TOOLS.has(tool)) return { decision: 'confirm', reason: 'This step can change files or settings.' };

  // Unknown tools never run silently.
  return { decision: 'confirm', reason: 'Unrecognised step.' };
}

module.exports = { classify, isBlockedShell, isSafeShell, MODES };
