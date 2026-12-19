'use strict';

// Any service that speaks the OpenAI Chat Completions format with tool calling:
// OpenAI, OpenRouter, Google Gemini (its OpenAI-compatible endpoint), Groq,
// LM Studio and Ollama (http://localhost:11434/v1) for fully local models.
//
// The model must support tool calling. Clicking needs a model that can see images.

const PRESETS = {
  openai: 'https://api.openai.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
  ollama: 'http://localhost:11434/v1',
  lmstudio: 'http://localhost:1234/v1',
};

// Keep only the newest few screenshots in the history to save tokens.
const KEEP_IMAGES = 2;

class OpenAICompatibleSession {
  constructor({ apiKey, model, system, tools, baseURL, fetchImpl }) {
    this.apiKey = apiKey || '';
    this.model = model;
    this.baseURL = (baseURL || PRESETS.openai).replace(/\/+$/, '');
    this.fetch = fetchImpl || globalThis.fetch;
    this.tools = tools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.schema },
    }));
    this.messages = [{ role: 'system', content: system }];
  }

  addUserMessage(text) {
    this.messages.push({ role: 'user', content: text });
  }

  addToolResults(results) {
    const images = [];
    for (const r of results) {
      let text = r.text || (r.image ? 'Screenshot attached in the next message.' : 'done');
      if (r.isError) text = `ERROR: ${text}`;
      this.messages.push({ role: 'tool', tool_call_id: r.id, content: text });
      if (r.image) images.push(r.image);
    }
    // Chat Completions does not accept images inside tool messages, so they
    // follow as a user message.
    if (images.length) {
      this.messages.push({
        role: 'user',
        content: [
          { type: 'text', text: 'Latest screenshot:' },
          ...images.map((b64) => ({ type: 'image_url', image_url: { url: `data:image/png;base64,${b64}` } })),
        ],
      });
      this.pruneImages();
    }
  }

  pruneImages() {
    let seen = 0;
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i];
      if (m.role !== 'user' || !Array.isArray(m.content)) continue;
      if (!m.content.some((c) => c.type === 'image_url')) continue;
      seen += 1;
      if (seen > KEEP_IMAGES) {
        m.content = [{ type: 'text', text: '(older screenshot removed to save space)' }];
      }
    }
  }

  async next({ signal } = {}) {
    const headers = { 'content-type': 'application/json' };
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;
    const res = await this.fetch(`${this.baseURL}/chat/completions`, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({ model: this.model, messages: this.messages, tools: this.tools, tool_choice: 'auto' }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Model service answered ${res.status}: ${body.slice(0, 500)}`);
    }
    const data = await res.json();
    const choice = data.choices && data.choices[0];
    if (!choice) throw new Error('The model service returned no answer.');
    const msg = choice.message || {};
    const toolCallsRaw = msg.tool_calls || [];

    this.messages.push({
      role: 'assistant',
      content: msg.content || null,
      ...(toolCallsRaw.length ? { tool_calls: toolCallsRaw } : {}),
    });

    const toolCalls = toolCallsRaw.map((tc, i) => {
      let input = {};
      try {
        input = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
      } catch {
        input = { __invalid_json: tc.function.arguments };
      }
      return { id: tc.id || `call_${i}`, name: tc.function.name, input };
    });

    return { text: (msg.content || '').trim(), toolCalls, stopReason: choice.finish_reason };
  }

  needsContinue() {
    return false;
  }

  async listModels() {
    const headers = {};
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;
    const res = await this.fetch(`${this.baseURL}/models`, { headers });
    if (!res.ok) throw new Error(`Model list failed: ${res.status}`);
    const data = await res.json();
    return (data.data || []).map((m) => m.id);
  }
}

module.exports = { OpenAICompatibleSession, PRESETS };
