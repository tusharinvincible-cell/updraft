'use strict';

const {
  app, BrowserWindow, ipcMain, globalShortcut, screen, shell, safeStorage, systemPreferences, Notification,
} = require('electron');
const path = require('path');
const { execFile } = require('child_process');

const { SettingsStore } = require('./settings');
const { createSession, PROVIDERS } = require('./agent/providers');
const { TOOLS, systemPrompt } = require('./agent/tools');
const { AgentRun } = require('./agent/loop');
const { MacExecutor } = require('./mac/executor');

const APP_NAME = 'Updraft';
app.setName(APP_NAME);

let store;
let mainWin = null;
let barWin = null;
let overlayWin = null;
let current = null; // { run, executor }
let returnToApp = null; // bundle id of the app that was in front before we showed ourselves
const pending = new Map(); // requestId -> resolve
let nextId = 1;

const isMac = process.platform === 'darwin';

function osa(args) {
  return new Promise((resolve) => {
    execFile('osascript', args, { timeout: 5000 }, (err, stdout) => resolve(err ? '' : String(stdout).trim()));
  });
}

async function frontmostAppId() {
  if (!isMac) return null;
  const out = await osa([
    '-e', 'tell application "System Events"',
    '-e', 'set p to first process whose frontmost is true',
    '-e', 'return (bundle identifier of p) & "|" & (unix id of p)',
    '-e', 'end tell',
  ]);
  const [id, pid] = out.split('|');
  // Ignore ourselves (Electron helper processes share our app).
  if (!id || Number(pid) === process.pid) return null;
  return id;
}

async function activateApp(bundleId) {
  if (!isMac || !bundleId) return;
  await osa(['-e', 'on run argv', '-e', 'tell application id (item 1 of argv) to activate', '-e', 'end run', bundleId]);
}

// ---------- windows ----------

function createMainWindow() {
  mainWin = new BrowserWindow({
    width: 460,
    height: 680,
    minWidth: 380,
    minHeight: 480,
    show: false,
    title: APP_NAME,
    titleBarStyle: 'hiddenInset',
    vibrancy: 'under-window',
    visualEffectState: 'active',
    backgroundColor: '#00000000',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  mainWin.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWin.once('ready-to-show', () => mainWin.show());
  mainWin.on('closed', () => { mainWin = null; });
}

function createBarWindow() {
  const { workArea } = screen.getPrimaryDisplay();
  const width = 560;
  barWin = new BrowserWindow({
    width,
    height: 64,
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: workArea.y + 8,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    focusable: false,
    skipTaskbar: true,
    hasShadow: true,
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  barWin.setAlwaysOnTop(true, 'screen-saver');
  barWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  barWin.loadFile(path.join(__dirname, 'renderer', 'bar.html'));
}

function createOverlayWindow() {
  const { bounds } = screen.getPrimaryDisplay();
  overlayWin = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: true,
    focusable: false,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    enableLargerThanScreen: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  overlayWin.setIgnoreMouseEvents(true);
  overlayWin.setAlwaysOnTop(true, 'screen-saver');
  overlayWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  overlayWin.loadFile(path.join(__dirname, 'renderer', 'overlay.html'));
}

function broadcast(channel, payload) {
  for (const w of [mainWin, barWin, overlayWin]) {
    if (w && !w.isDestroyed()) w.webContents.send(channel, payload);
  }
}

async function showMain() {
  if (!mainWin) createMainWindow();
  if (!current) returnToApp = await frontmostAppId();
  mainWin.show();
  mainWin.focus();
  app.focus({ steal: true });
}

// While a task runs, the panel steps aside so the AI works in the user's apps.
async function stepAside() {
  if (mainWin && mainWin.isVisible()) mainWin.hide();
  if (barWin) barWin.showInactive();
  if (overlayWin) overlayWin.showInactive();
  if (isMac) {
    // Hand the keyboard back to the app the user was in (Finder if we don't know),
    // so the AI's typing never lands in our own panel.
    await activateApp(returnToApp || 'com.apple.finder');
  }
}

function setUiHidden(hidden) {
  for (const w of [barWin, overlayWin]) {
    if (w && !w.isDestroyed() && w.isVisible()) w.setOpacity(hidden ? 0 : 1);
  }
  // Give the window server a moment so the screenshot or click sees the change.
  return new Promise((r) => setTimeout(r, 60));
}

// Ask the user something in the main panel, then step aside again.
async function askInPanel(channel, payload) {
  const requestId = nextId++;
  const backTo = await frontmostAppId();
  await showMain();
  mainWin.webContents.send(channel, { requestId, ...payload });
  if (isMac && Notification.isSupported() && !mainWin.isFocused()) {
    new Notification({ title: APP_NAME, body: channel === 'agent:approve' ? 'A step needs your approval.' : 'I have a question for you.' }).show();
  }
  const answer = await new Promise((resolve) => pending.set(requestId, resolve));
  if (current) {
    returnToApp = backTo;
    await stepAside();
  }
  return answer;
}

// ---------- tasks ----------

async function startTask(text) {
  if (current) throw new Error('A task is already running.');
  const settings = store.load();
  const provider = settings.provider;
  const meta = PROVIDERS.find((p) => p.id === provider);
  const apiKey = store.getKey(provider);
  if (meta && meta.needsKey && !apiKey) throw new Error('Add your API key in Settings first.');
  const model = settings.models[provider] || (meta && meta.defaultModel);
  if (!model) throw new Error('Choose a model in Settings first.');

  const executor = new MacExecutor({
    hideUi: () => setUiHidden(true),
    showUi: () => setUiHidden(false),
    showPointer: (p) => overlayWin && overlayWin.webContents.send('overlay:pointer', p),
    trashItem: (p) => shell.trashItem(p),
  });

  let screenSize = null;
  try {
    const d = screen.getPrimaryDisplay();
    const { resizedSize } = require('./mac/geometry');
    screenSize = resizedSize(Math.round(d.size.width * d.scaleFactor), Math.round(d.size.height * d.scaleFactor));
  } catch { /* the model is told to take a screenshot first */ }

  const session = createSession({
    provider,
    apiKey,
    model,
    baseURL: settings.baseURLs[provider],
    effort: settings.effort,
    tools: TOOLS,
    system: systemPrompt({
      appName: APP_NAME,
      screen: screenSize,
      home: app.getPath('home'),
      now: new Date().toString(),
    }),
  });

  const run = new AgentRun({
    session,
    executor,
    mode: settings.mode,
    maxSteps: settings.maxSteps,
    approve: (req) => askInPanel('agent:approve', req),
    askUser: (question) => askInPanel('agent:ask', { question }),
    userTookOver: () => executor.userTookOver(),
  });

  for (const type of ['status', 'say', 'step', 'result']) {
    run.on(type, (data) => broadcast('agent:event', { type, data }));
  }
  run.on('done', async (data) => {
    broadcast('agent:event', { type: 'done', data });
    current = null;
    if (barWin) barWin.hide();
    if (overlayWin) overlayWin.hide();
    for (const resolve of pending.values()) resolve('');
    pending.clear();
    await showMain();
  });

  current = { run, executor };
  broadcast('agent:event', { type: 'start', data: { task: text } });
  await stepAside();
  run.run(text); // runs in the background; progress arrives as events
  return true;
}

function stopTask() {
  if (!current) return;
  current.run.stop();
  for (const resolve of pending.values()) resolve(current ? 'deny' : '');
  pending.clear();
}

// ---------- IPC ----------

function registerIpc() {
  ipcMain.handle('settings:get', () => {
    const s = store.load();
    const keys = Object.fromEntries(PROVIDERS.map((p) => [p.id, store.hasKey(p.id)]));
    return { settings: s, providers: PROVIDERS, hasKey: keys, appName: APP_NAME };
  });
  ipcMain.handle('settings:save', (_e, { settings, apiKey }) => {
    const saved = store.save(settings);
    if (typeof apiKey === 'string' && apiKey.trim()) store.setKey(saved.provider, apiKey.trim());
    registerShortcuts();
    return saved;
  });
  ipcMain.handle('settings:clear-key', (_e, provider) => store.setKey(provider, ''));
  ipcMain.handle('models:list', async () => {
    const s = store.load();
    const session = createSession({
      provider: s.provider,
      apiKey: store.getKey(s.provider),
      model: s.models[s.provider] || 'none',
      baseURL: s.baseURLs[s.provider],
      system: '',
      tools: [],
    });
    return session.listModels();
  });
  ipcMain.handle('permissions:check', () => {
    if (!isMac) return { screen: 'unsupported', accessibility: false, platform: process.platform };
    return {
      screen: systemPreferences.getMediaAccessStatus('screen'),
      accessibility: systemPreferences.isTrustedAccessibilityClient(false),
      platform: process.platform,
    };
  });
  ipcMain.handle('permissions:open', (_e, kind) => {
    if (kind === 'accessibility') systemPreferences.isTrustedAccessibilityClient(true);
    const pane = kind === 'screen' ? 'Privacy_ScreenCapture' : 'Privacy_Accessibility';
    return shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane}`);
  });
  ipcMain.handle('task:run', (_e, text) => startTask(String(text || '').trim()));
  ipcMain.handle('task:stop', () => stopTask());
  ipcMain.on('agent:answer', (_e, { requestId, answer }) => {
    const resolve = pending.get(requestId);
    if (resolve) {
      pending.delete(requestId);
      resolve(answer);
    }
  });
}

function registerShortcuts() {
  globalShortcut.unregisterAll();
  const s = store.load();
  try {
    globalShortcut.register(s.summonShortcut, () => {
      if (mainWin && mainWin.isVisible() && mainWin.isFocused() && !current) mainWin.hide();
      else showMain();
    });
  } catch { /* invalid shortcut text; the Settings screen shows the value */ }
  try {
    globalShortcut.register(s.stopShortcut, () => stopTask());
  } catch { /* ignore */ }
}

app.whenReady().then(() => {
  store = new SettingsStore({ dir: app.getPath('userData'), safeStorage });
  registerIpc();
  createMainWindow();
  createBarWindow();
  createOverlayWindow();
  registerShortcuts();
  app.on('activate', () => showMain());
});

app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => { /* stay in the background; the shortcut brings the panel back */ });
