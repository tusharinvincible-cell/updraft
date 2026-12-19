'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { AgentRun } = require('../src/agent/loop');

// A scripted model: returns the queued turns in order and records what it was sent.
function fakeSession(turns) {
  return {
    sent: [],
    results: [],
    addUserMessage(t) { this.sent.push(t); },
    addToolResults(r) { this.results.push(...r); },
    async next() {
      const t = turns.shift();
      if (!t) throw new Error('script ran out');
      return { text: '', toolCalls: [], stopReason: 'tool_use', ...t };
    },
    needsContinue: (r) => r === 'pause_turn',
  };
}

function fakeExecutor() {
  return {
    calls: [],
    async run(tool, input) {
      this.calls.push({ tool, input });
      if (tool === 'screenshot') return { image: 'AAAA', text: 'Screenshot 100x100.' };
      if (tool === 'read_file') throw new Error('no such file');
      return { text: 'ok' };
    },
  };
}

test('runs steps and finishes with the summary', async () => {
  const session = fakeSession([
    { toolCalls: [{ id: '1', name: 'screenshot', input: {} }] },
    { toolCalls: [{ id: '2', name: 'click', input: { x: 5, y: 5 } }] },
    { toolCalls: [{ id: '3', name: 'finish', input: { summary: 'All done' } }] },
  ]);
  const executor = fakeExecutor();
  const run = new AgentRun({ session, executor });
  const out = await run.run('do it');
  assert.deepEqual(out, { summary: 'All done', reason: 'finished' });
  assert.deepEqual(executor.calls.map((c) => c.tool), ['screenshot', 'click']);
  assert.equal(session.results[0].image, 'AAAA');
  assert.deepEqual(session.sent, ['do it']);
});

test('asks before a risky step and respects a no', async () => {
  const session = fakeSession([
    { toolCalls: [{ id: '1', name: 'run_shell', input: { command: 'mkdir ~/x', why: 'make a folder' } }] },
    { toolCalls: [{ id: '2', name: 'finish', input: { summary: 'ok' } }] },
  ]);
  const executor = fakeExecutor();
  const asked = [];
  const run = new AgentRun({ session, executor, approve: async (req) => { asked.push(req.tool); return 'deny'; } });
  await run.run('x');
  assert.deepEqual(asked, ['run_shell']);
  assert.equal(executor.calls.length, 0);
  assert.equal(session.results[0].isError, true);
  assert.match(session.results[0].text, /declined/);
});

test('allow for this task skips later questions for the same kind of step, but not sends', async () => {
  const session = fakeSession([
    { toolCalls: [{ id: '1', name: 'write_file', input: { path: '~/a', content: '1' } }] },
    { toolCalls: [{ id: '2', name: 'write_file', input: { path: '~/b', content: '2' } }] },
    { toolCalls: [{ id: '3', name: 'press_keys', input: { keys: 'return', consequential: true } }] },
    { toolCalls: [{ id: '4', name: 'finish', input: { summary: 'ok' } }] },
  ]);
  const executor = fakeExecutor();
  const asked = [];
  const run = new AgentRun({ session, executor, approve: async (req) => { asked.push(req.tool); return 'allow-all'; } });
  await run.run('x');
  assert.deepEqual(asked, ['write_file', 'press_keys']);
  assert.equal(executor.calls.length, 3);
});

test('blocked commands never reach the Mac', async () => {
  const session = fakeSession([
    { toolCalls: [{ id: '1', name: 'run_shell', input: { command: 'sudo rm -rf /', why: 'x' } }] },
    { toolCalls: [{ id: '2', name: 'finish', input: { summary: 'ok' } }] },
  ]);
  const executor = fakeExecutor();
  const run = new AgentRun({ session, executor, mode: 'autopilot', approve: async () => 'allow' });
  await run.run('x');
  assert.equal(executor.calls.length, 0);
  assert.match(session.results[0].text, /Blocked/);
});

test('a failing step is reported back to the model, not fatal', async () => {
  const session = fakeSession([
    { toolCalls: [{ id: '1', name: 'read_file', input: { path: '~/nope' } }] },
    { text: 'The file is missing.', toolCalls: [] },
  ]);
  const run = new AgentRun({ session, executor: fakeExecutor() });
  const out = await run.run('x');
  assert.equal(session.results[0].isError, true);
  assert.equal(out.reason, 'answered');
  assert.equal(out.summary, 'The file is missing.');
});

test('ask_user passes the answer back', async () => {
  const session = fakeSession([
    { toolCalls: [{ id: '1', name: 'ask_user', input: { question: 'Which folder?' } }] },
    { toolCalls: [{ id: '2', name: 'finish', input: { summary: 'ok' } }] },
  ]);
  const run = new AgentRun({ session, executor: fakeExecutor(), askUser: async () => 'Desktop' });
  await run.run('x');
  assert.match(session.results[0].text, /Desktop/);
});

test('moving the mouse pauses, and silence stops the task', async () => {
  const session = fakeSession([
    { toolCalls: [{ id: '1', name: 'click', input: { x: 1, y: 1 } }] },
    { toolCalls: [{ id: '2', name: 'finish', input: { summary: 'ok' } }] },
  ]);
  const executor = fakeExecutor();
  const run = new AgentRun({ session, executor, userTookOver: async () => true, askUser: async () => '' });
  const out = await run.run('x');
  assert.equal(executor.calls.length, 0);
  assert.equal(out.reason, 'stopped');
});

test('the step limit ends a runaway task', async () => {
  const turns = Array.from({ length: 20 }, (_, i) => ({ toolCalls: [{ id: String(i), name: 'wait', input: { seconds: 0 } }] }));
  const run = new AgentRun({ session: fakeSession(turns), executor: fakeExecutor(), maxSteps: 3 });
  const out = await run.run('x');
  assert.equal(out.reason, 'limit');
});

test('stop() aborts a waiting model request and ends the run', async () => {
  const session = fakeSession([]);
  session.next = ({ signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')));
  });
  const run = new AgentRun({ session, executor: fakeExecutor() });
  const p = run.run('x');
  setTimeout(() => run.stop(), 10);
  const out = await p;
  assert.equal(out.reason, 'stopped');
});

test('a refusal ends the task with the model\'s words', async () => {
  const session = fakeSession([{ text: 'I can\'t help with that.', stopReason: 'refusal' }]);
  const out = await new AgentRun({ session, executor: fakeExecutor() }).run('x');
  assert.equal(out.reason, 'refusal');
});
