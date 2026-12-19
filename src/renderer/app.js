'use strict';

const api = window.updraft;
const $ = (id) => document.getElementById(id);

const feed = $('feed');
const taskBox = $('task');
const goBtn = $('go');
const stopBtn = $('stop');
let state = { settings: null, providers: [], hasKey: {} };
let running = false;

const ICONS = {
  screenshot: '◉', click: '➚', drag: '⇢', scroll: '↕', mouse_move: '➚', type_text: '⌨', press_keys: '⌨',
  open_app: '▣', open_url: '🔗', run_shell: '$', run_applescript: '✎', list_directory: '▤', read_file: '▤',
  write_file: '✎', move_to_trash: '🗑', wait: '…', ask_user: '?', get_screen_info: 'ⓘ', finish: '✓',
};

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function add(node) {
  $('empty').classList.add('hidden');
  feed.appendChild(node);
  feed.scrollTop = feed.scrollHeight;
}

function setStatus(text, kind = '') {
  $('status-text').textContent = text;
  $('status').className = `status ${kind}`;
}

function setRunning(on) {
  running = on;
  goBtn.classList.toggle('hidden', on);
  stopBtn.classList.toggle('hidden', !on);
  taskBox.disabled = on;
  if (!on) setStatus('Ready');
}

function stepLabel(tool, input) {
  switch (tool) {
    case 'screenshot': return 'Looked at the screen';
    case 'click': return `${input.count === 2 ? 'Double-clicked' : input.button === 'right' ? 'Right-clicked' : 'Clicked'} at ${input.x}, ${input.y}`;
    case 'type_text': return `Typed "${String(input.text).slice(0, 60)}${String(input.text).length > 60 ? '…' : ''}"`;
    case 'press_keys': return `Pressed ${input.keys}`;
    case 'open_app': return `Opened ${input.name}`;
    case 'open_url': return `Opened ${input.url}`;
    case 'run_shell': return input.why || 'Ran a command';
    case 'run_applescript': return input.why || 'Ran a script';
    case 'list_directory': return `Listed ${input.path}`;
    case 'read_file': return `Read ${input.path}`;
    case 'write_file': return `Saved ${input.path}`;
    case 'move_to_trash': return `Moved ${input.path} to the Trash`;
    case 'scroll': return `Scrolled ${input.dy > 0 ? 'down' : 'up'}`;
    case 'drag': return 'Dragged';
    case 'wait': return `Waited ${input.seconds}s`;
    case 'get_screen_info': return 'Checked which apps are open';
    default: return tool;
  }
}

function describeForApproval(tool, input) {
  switch (tool) {
    case 'run_shell': return { title: input.why || 'Run a command', detail: input.command };
    case 'run_applescript': return { title: input.why || 'Run a script', detail: input.script };
    case 'write_file': return { title: `Save ${input.path}`, detail: String(input.content).slice(0, 2000) };
    case 'move_to_trash': return { title: `Move ${input.path} to the Trash`, detail: '' };
    case 'type_text': return { title: 'Type this text', detail: input.text };
    case 'press_keys': return { title: `Press ${input.keys}`, detail: '' };
    case 'click': return { title: `Click at ${input.x}, ${input.y}`, detail: '' };
    case 'open_url': return { title: 'Open this link', detail: input.url };
    case 'open_app': return { title: `Open ${input.name}`, detail: '' };
    default: return { title: stepLabel(tool, input), detail: JSON.stringify(input, null, 2) };
  }
}

// ---------- agent events ----------

let lastStepNode = null;

api.on('agent:event', ({ type, data }) => {
  if (type === 'start') {
    setRunning(true);
    setStatus('Starting…', 'busy');
  } else if (type === 'status') {
    setStatus(data, data.startsWith('Waiting') || data.startsWith('Paused') ? 'waiting' : 'busy');
  } else if (type === 'say') {
    add(el('div', 'msg ai', data));
  } else if (type === 'step') {
    if (data.tool === 'finish' || data.tool === 'ask_user') return;
    const row = el('div', 'step');
    row.appendChild(el('span', 'ico', ICONS[data.tool] || '•'));
    row.appendChild(el('span', '', stepLabel(data.tool, data.input || {})));
    lastStepNode = row;
    add(row);
  } else if (type === 'result') {
    if (!data.ok && lastStepNode) {
      lastStepNode.classList.add('fail');
      lastStepNode.appendChild(el('span', '', ` — ${data.text}`));
    }
  } else if (type === 'done') {
    add(el('div', 'msg done', data.summary));
    setRunning(false);
    taskBox.focus();
  }
});

api.on('agent:approve', ({ requestId, tool, input, reason }) => {
  const { title, detail } = describeForApproval(tool, input || {});
  const card = el('div', 'ask');
  card.appendChild(el('h3', '', `Allow this step? ${title}`));
  card.appendChild(el('div', 'muted small', reason));
  if (detail) card.appendChild(el('pre', '', detail));
  const row = el('div', 'row');
  const deny = el('button', 'secondary', 'Don\'t allow');
  const allowAll = el('button', 'secondary', 'Allow for this task');
  const allow = el('button', 'primary', 'Allow');
  if (input && input.consequential) allowAll.classList.add('hidden');
  row.append(el('span', 'muted small', ''), deny, allowAll, allow);
  card.appendChild(row);
  add(card);
  allow.focus();
  const answer = (a, label) => {
    api.answer(requestId, a);
    // An allowed step is listed by the next event; a declined one stays visible here.
    if (a === 'deny') card.replaceWith(Object.assign(el('div', 'step fail'), { textContent: `${label}: ${title}` }));
    else card.remove();
  };
  allow.onclick = () => answer('allow', 'Allowed');
  allowAll.onclick = () => answer('allow-all', 'Allowed for this task');
  deny.onclick = () => answer('deny', 'Declined');
});

api.on('agent:ask', ({ requestId, question }) => {
  const card = el('div', 'ask');
  card.appendChild(el('h3', '', question));
  const input = el('input');
  input.placeholder = 'Your answer';
  const row = el('div', 'row');
  const skip = el('button', 'secondary', 'Skip');
  const send = el('button', 'primary', 'Send');
  row.append(el('span', 'muted small', ''), skip, send);
  card.append(input, row);
  add(card);
  input.focus();
  const done = (text) => {
    api.answer(requestId, text);
    card.replaceWith(el('div', 'msg user', text || '(skipped)'));
  };
  send.onclick = () => done(input.value.trim());
  skip.onclick = () => done('');
  input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); done(input.value.trim()); } };
});

// ---------- composer ----------

$('composer').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = taskBox.value.trim();
  if (!text || running) return;
  add(el('div', 'msg user', text));
  taskBox.value = '';
  try {
    await api.run(text);
  } catch (err) {
    add(el('div', 'step fail', cleanError(err)));
    setRunning(false);
  }
});

taskBox.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    $('composer').requestSubmit();
  }
});

stopBtn.onclick = () => api.stop();

function cleanError(err) {
  return String(err && err.message ? err.message : err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

// ---------- permissions ----------

async function checkPermissions() {
  const p = await api.checkPermissions();
  if (p.platform !== 'darwin') {
    $('setup').classList.remove('hidden');
    $('setup').querySelector('h2').textContent = 'This app controls a Mac';
    $('perm-screen').textContent = 'needs macOS';
    $('perm-access').textContent = 'needs macOS';
    return;
  }
  const screenOk = p.screen === 'granted';
  $('perm-screen').textContent = screenOk ? 'allowed' : 'not allowed';
  $('perm-screen').classList.toggle('ok', screenOk);
  $('perm-access').textContent = p.accessibility ? 'allowed' : 'not allowed';
  $('perm-access').classList.toggle('ok', p.accessibility);
  $('setup').classList.toggle('hidden', screenOk && p.accessibility);
}
document.querySelectorAll('[data-perm]').forEach((b) => { b.onclick = () => api.openPermission(b.dataset.perm); });
$('recheck').onclick = checkPermissions;

// ---------- settings ----------

const MODE_LABEL = { careful: 'Careful mode', balanced: 'Balanced mode', autopilot: 'Autopilot mode' };

async function loadSettings() {
  state = await api.getSettings();
  document.title = state.appName;
  $('app-name').textContent = state.appName;
  $('mode-label').textContent = `${MODE_LABEL[state.settings.mode]} · ${state.settings.models[state.settings.provider] || 'no model chosen'}`;
}

function fillProviderFields() {
  const id = $('provider').value;
  const meta = state.providers.find((p) => p.id === id) || {};
  $('model').value = state.settings.models[id] || meta.defaultModel || '';
  $('baseurl').value = state.settings.baseURLs[id] || '';
  $('baseurl-row').classList.toggle('hidden', id === 'anthropic');
  $('baseurl').placeholder = id === 'custom' ? 'https://…/v1 (required)' : 'Leave empty for the usual address';
  $('apikey').value = '';
  $('key-state').textContent = state.hasKey[id] ? 'A key is saved in your Keychain. Paste a new one to replace it.' : meta.needsKey ? 'No key saved yet.' : 'Not needed for local models.';
}

$('open-settings').onclick = async () => {
  await loadSettings();
  const s = state.settings;
  $('provider').innerHTML = '';
  for (const p of state.providers) {
    const o = el('option', '', p.label);
    o.value = p.id;
    $('provider').appendChild(o);
  }
  $('provider').value = s.provider;
  fillProviderFields();
  $('mode').value = s.mode;
  $('maxsteps').value = s.maxSteps;
  $('effort').value = s.effort;
  $('summon').value = s.summonShortcut;
  $('stopkey').value = s.stopShortcut;
  $('settings-error').textContent = '';
  $('settings').showModal();
};
$('provider').onchange = fillProviderFields;

$('load-models').onclick = async () => {
  $('settings-error').textContent = '';
  try {
    await saveSettings();
    const ids = await api.listModels();
    const list = $('model-list');
    list.innerHTML = '';
    ids.forEach((id) => { const o = el('option'); o.value = id; list.appendChild(o); });
    $('settings-error').textContent = ids.length ? `${ids.length} models found. Click the Model box to pick one.` : 'No models found.';
  } catch (err) {
    $('settings-error').textContent = cleanError(err);
  }
};

async function saveSettings() {
  const id = $('provider').value;
  const s = state.settings;
  const next = {
    provider: id,
    models: { ...s.models, [id]: $('model').value.trim() },
    baseURLs: { ...s.baseURLs, [id]: $('baseurl').value.trim() },
    mode: $('mode').value,
    maxSteps: Math.max(5, Math.min(300, Number($('maxsteps').value) || 60)),
    effort: $('effort').value,
    summonShortcut: $('summon').value.trim() || 'Alt+Space',
    stopShortcut: $('stopkey').value.trim() || 'CommandOrControl+Shift+Escape',
  };
  await api.saveSettings(next, $('apikey').value);
  $('apikey').value = '';
  await loadSettings();
  fillProviderFields();
}

$('save').onclick = async (e) => {
  e.preventDefault();
  try {
    await saveSettings();
    $('settings').close();
  } catch (err) {
    $('settings-error').textContent = cleanError(err);
  }
};

loadSettings().then(() => {
  if (!state.settings.models[state.settings.provider] || !Object.values(state.hasKey).some(Boolean)) {
    add(el('div', 'step', 'Start in Settings (⚙︎): pick an AI service and paste its API key. Local models through Ollama need no key.'));
  }
});
checkPermissions();
