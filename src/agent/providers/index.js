'use strict';

const { AnthropicSession } = require('./anthropic');
const { OpenAICompatibleSession, PRESETS } = require('./openai-compatible');

const PROVIDERS = [
  { id: 'anthropic', label: 'Claude (Anthropic)', defaultModel: 'claude-sonnet-5-5', needsKey: true },
  { id: 'openai', label: 'OpenAI', defaultModel: '', needsKey: true },
  { id: 'openrouter', label: 'OpenRouter', defaultModel: '', needsKey: true },
  { id: 'gemini', label: 'Google Gemini', defaultModel: '', needsKey: true },
  { id: 'ollama', label: 'Ollama (local, free)', defaultModel: '', needsKey: false },
  { id: 'lmstudio', label: 'LM Studio (local, free)', defaultModel: '', needsKey: false },
  { id: 'custom', label: 'Other OpenAI-compatible', defaultModel: '', needsKey: false },
];

function createSession({ provider, apiKey, model, baseURL, system, tools, effort }) {
  if (provider === 'anthropic') {
    return new AnthropicSession({ apiKey, model, system, tools, effort, baseURL: baseURL || undefined });
  }
  const url = provider === 'custom' ? baseURL : baseURL || PRESETS[provider];
  if (!url) throw new Error('Add the service address in Settings.');
  return new OpenAICompatibleSession({ apiKey, model, system, tools, baseURL: url });
}

module.exports = { createSession, PROVIDERS };
