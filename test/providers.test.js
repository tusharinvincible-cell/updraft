'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { AnthropicSession } = require('../src/agent/providers/anthropic');
const { OpenAICompatibleSession } = require('../src/agent/providers/openai-compatible');
const { TOOLS } = require('../src/agent/tools');

function fakeAnthropicClient(responses) {
  const calls = [];
  const create = async (params, opts) => {
    calls.push({ params: JSON.parse(JSON.stringify(params)), opts });
    return responses.shift();
  };
  return { calls, messages: { create }, beta: { messages: { create } } };
}

test('Claude: tools, tool results with screenshots, and history kept as returned', async () => {
  const assistantContent = [
    { type: 'thinking', thinking: '', signature: 'sig' },
    { type: 'text', text: 'Looking first.' },
    { type: 'tool_use', id: 'tu_1', name: 'screenshot', input: {} },
  ];
  const client = fakeAnthropicClient([
    { content: assistantContent, stop_reason: 'tool_use' },
    { content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn' },
  ]);
  const s = new AnthropicSession({ client, model: 'claude-sonnet-5-5', system: 'sys', tools: TOOLS });
  s.addUserMessage('open notes');
  const t1 = await s.next();
  assert.equal(t1.text, 'Looking first.');
  assert.deepEqual(t1.toolCalls, [{ id: 'tu_1', name: 'screenshot', input: {} }]);
  s.addToolResults([{ id: 'tu_1', text: 'Screenshot 10x10.', image: 'QUJD' }]);
  await s.next();

  const second = client.calls[1].params;
  // fallbacks requested for a model that supports them, via the beta endpoint
  assert.equal(second.fallbacks, 'default');
  assert.deepEqual(second.betas, ['server-side-fallback-2026-07-01']);
  assert.deepEqual(second.tool_choice, { type: 'auto' });
  assert.equal(second.tools.length, TOOLS.length);
  assert.ok(second.tools.every((t) => t.input_schema && t.name));
  // the assistant turn is passed back untouched, thinking block included
  assert.deepEqual(second.messages[1], { role: 'assistant', content: assistantContent });
  const result = second.messages[2].content[0];
  assert.equal(result.type, 'tool_result');
  assert.equal(result.tool_use_id, 'tu_1');
  assert.equal(result.content[1].type, 'image');
  assert.equal(result.content[1].source.data, 'QUJD');
});

test('Claude: models without server fallbacks use the plain endpoint', async () => {
  const client = fakeAnthropicClient([{ content: [{ type: 'text', text: 'hi' }], stop_reason: 'end_turn' }]);
  const s = new AnthropicSession({ client, model: 'claude-haiku-5-5', system: 'sys', tools: TOOLS });
  s.addUserMessage('x');
  await s.next();
  assert.equal(client.calls[0].params.fallbacks, undefined);
  assert.equal(client.calls[0].params.betas, undefined);
});

test('OpenAI-compatible: tool calls, images after tool messages, old screenshots pruned', async () => {
  const bodies = [];
  const replies = [];
  for (let i = 0; i < 4; i++) {
    replies.push({
      choices: [{
        finish_reason: 'tool_calls',
        message: { content: null, tool_calls: [{ id: `c${i}`, type: 'function', function: { name: 'screenshot', arguments: '{}' } }] },
      }],
    });
  }
  const fetchImpl = async (url, init) => {
    bodies.push({ url, body: JSON.parse(init.body), headers: init.headers });
    return { ok: true, json: async () => replies.shift() };
  };
  const s = new OpenAICompatibleSession({ apiKey: 'k', model: 'm', system: 'sys', tools: TOOLS, baseURL: 'http://localhost:11434/v1/', fetchImpl });
  s.addUserMessage('go');
  for (let i = 0; i < 4; i++) {
    const t = await s.next();
    assert.equal(t.toolCalls[0].name, 'screenshot');
    s.addToolResults([{ id: t.toolCalls[0].id, image: 'IMG' + i }]);
  }
  assert.equal(bodies[0].url, 'http://localhost:11434/v1/chat/completions');
  assert.equal(bodies[0].headers.authorization, 'Bearer k');
  assert.equal(bodies[0].body.tools[0].type, 'function');
  const withImages = s.messages.filter((m) => Array.isArray(m.content) && m.content.some((c) => c.type === 'image_url'));
  assert.equal(withImages.length, 2);
  // every tool call has a matching tool message
  const toolMsgs = s.messages.filter((m) => m.role === 'tool').map((m) => m.tool_call_id);
  assert.deepEqual(toolMsgs, ['c0', 'c1', 'c2', 'c3']);
});

test('OpenAI-compatible: bad JSON arguments are flagged, errors are readable', async () => {
  const fetchImpl = async () => ({
    ok: true,
    json: async () => ({ choices: [{ message: { tool_calls: [{ id: 'x', function: { name: 'click', arguments: '{bad' } }] } }] }),
  });
  const s = new OpenAICompatibleSession({ model: 'm', system: 's', tools: TOOLS, baseURL: 'http://x/v1', fetchImpl });
  s.addUserMessage('go');
  const t = await s.next();
  assert.equal(t.toolCalls[0].input.__invalid_json, '{bad');

  const failing = new OpenAICompatibleSession({
    model: 'm', system: 's', tools: TOOLS, baseURL: 'http://x/v1',
    fetchImpl: async () => ({ ok: false, status: 401, text: async () => 'bad key' }),
  });
  failing.addUserMessage('go');
  await assert.rejects(failing.next(), /401/);
});
