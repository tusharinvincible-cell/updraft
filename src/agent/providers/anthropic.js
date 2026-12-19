'use strict';

// Claude, through the official Anthropic SDK.
//
// Notes for current Claude models:
// - The assistant turn is appended exactly as returned (thinking blocks included),
//   and history is never edited, so thinking stays valid from turn to turn.
// - tool_choice stays "auto"; current models refuse forced tool choice.
// - A request can stop with stop_reason "refusal". For models that support it we
//   ask the server to retry on a fallback model ("fallbacks": "default").

const Anthropic = require('@anthropic-ai/sdk');

const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
// Model families that accept the server-side "fallbacks" parameter.
const FALLBACK_MODELS = /^claude-(fable-5-[12]|opus-5|sonnet-5-5)/;
// Model families that accept output_config.effort.
const EFFORT_MODELS = /^claude-((fable|mythos|opus|sonnet|haiku)-5|opus-4-[5-8]|sonnet-4-6)/;

class AnthropicSession {
  /**
   * @param {object} opts
   * @param {string} opts.apiKey
   * @param {string} opts.model
   * @param {string} opts.system
   * @param {Array} opts.tools neutral tool list from tools.js
   * @param {string} [opts.effort] low | medium | high
   * @param {object} [opts.client] injected client (tests)
   */
  constructor({ apiKey, model, system, tools, effort = 'medium', client, baseURL }) {
    this.client = client || new Anthropic({ apiKey: apiKey || undefined, baseURL: baseURL || undefined });
    this.model = model;
    this.system = system;
    this.effort = effort;
    this.tools = tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.schema,
    }));
    this.messages = [];
    this.pendingToolIds = [];
  }

  addUserMessage(text) {
    this.messages.push({ role: 'user', content: [{ type: 'text', text }] });
  }

  /** @param {Array<{id:string,text?:string,image?:string,isError?:boolean}>} results */
  addToolResults(results) {
    const content = results.map((r) => {
      const parts = [];
      if (r.text) parts.push({ type: 'text', text: r.text });
      if (r.image) parts.push({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: r.image } });
      if (parts.length === 0) parts.push({ type: 'text', text: 'done' });
      return { type: 'tool_result', tool_use_id: r.id, content: parts, ...(r.isError ? { is_error: true } : {}) };
    });
    this.messages.push({ role: 'user', content });
  }

  async next({ signal } = {}) {
    const useFallbacks = FALLBACK_MODELS.test(this.model);
    const params = {
      model: this.model,
      max_tokens: 16000,
      system: [{ type: 'text', text: this.system, cache_control: { type: 'ephemeral' } }],
      tools: this.tools,
      tool_choice: { type: 'auto' },
      messages: this.messages,
      ...(EFFORT_MODELS.test(this.model) ? { output_config: { effort: this.effort } } : {}),
    };

    let response;
    if (useFallbacks) {
      response = await this.client.beta.messages.create(
        { ...params, betas: [FALLBACK_BETA], fallbacks: 'default' },
        { signal },
      );
    } else {
      response = await this.client.messages.create(params, { signal });
    }

    // Keep the assistant turn exactly as returned.
    this.messages.push({ role: 'assistant', content: response.content });

    const text = response.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
      .trim();
    const toolCalls = response.content
      .filter((b) => b.type === 'tool_use')
      .map((b) => ({ id: b.id, name: b.name, input: b.input || {} }));

    return { text, toolCalls, stopReason: response.stop_reason };
  }

  /** Continue a turn that the server paused. */
  needsContinue(stopReason) {
    return stopReason === 'pause_turn';
  }

  async listModels() {
    const ids = [];
    for await (const m of this.client.models.list()) ids.push(m.id);
    return ids;
  }
}

module.exports = { AnthropicSession };
