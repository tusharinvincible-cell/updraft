'use strict';

const { EventEmitter } = require('events');
const { classify } = require('./policy');

/**
 * Runs one task: asks the model what to do, checks each step against the
 * permission policy, runs it on the Mac, feeds the result back, and repeats
 * until the model calls finish, the user stops it, or the step limit is hit.
 *
 * Events: 'status' (string), 'say' (model text), 'step' ({tool,input,decision}),
 * 'result' ({tool, ok, text}), 'done' ({summary, reason}).
 *
 * Hooks (async, supplied by the app):
 *   approve({tool, input, reason}) -> 'allow' | 'allow-all' | 'deny'
 *   askUser(question) -> string
 *   userTookOver() -> boolean   (true if the user moved the mouse since our last step)
 */
class AgentRun extends EventEmitter {
  constructor({ session, executor, mode = 'balanced', maxSteps = 60, approve, askUser, userTookOver }) {
    super();
    this.session = session;
    this.executor = executor;
    this.mode = mode;
    this.maxSteps = maxSteps;
    this.approve = approve || (async () => 'deny');
    this.askUser = askUser || (async () => '');
    this.userTookOver = userTookOver || (async () => false);
    this.alwaysAllowed = new Set();
    this.stopped = false;
    this.controller = new AbortController();
  }

  stop() {
    this.stopped = true;
    this.controller.abort();
  }

  async run(task) {
    this.session.addUserMessage(task);
    let steps = 0;
    try {
      while (!this.stopped) {
        if (steps >= this.maxSteps) {
          return this.finish(`Stopped after ${this.maxSteps} steps without finishing. You can raise the limit in Settings.`, 'limit');
        }
        this.emit('status', 'Thinking…');
        const turn = await this.session.next({ signal: this.controller.signal });
        if (this.stopped) break;
        if (turn.text) this.emit('say', turn.text);

        if (turn.stopReason === 'refusal') {
          return this.finish(turn.text || 'The model declined this task.', 'refusal');
        }
        if (this.session.needsContinue(turn.stopReason)) continue;
        if (turn.toolCalls.length === 0) {
          // The model answered without acting; treat its words as the result.
          return this.finish(turn.text || 'Done.', 'answered');
        }

        const results = [];
        let finished = null;
        for (const call of turn.toolCalls) {
          steps += 1;
          if (this.stopped) {
            results.push({ id: call.id, text: 'Stopped by the user.', isError: true });
            continue;
          }
          if (finished) {
            results.push({ id: call.id, text: 'Skipped: the task was already finished.' });
            continue;
          }
          const out = await this.handleCall(call);
          if (out.finish) finished = out.finish;
          results.push(out.result);
        }
        this.session.addToolResults(results);
        if (finished) return this.finish(finished, 'finished');
      }
      return this.finish('Stopped.', 'stopped');
    } catch (err) {
      if (this.stopped) return this.finish('Stopped.', 'stopped');
      return this.finish(`Something went wrong: ${err.message}`, 'error');
    }
  }

  async handleCall(call) {
    const { id, name, input } = call;

    if (input && input.__invalid_json !== undefined) {
      return { result: { id, text: 'The arguments were not valid JSON. Try again.', isError: true } };
    }
    if (name === 'finish') {
      this.emit('step', { tool: name, input, decision: 'auto' });
      return { finish: String(input.summary || 'Done.'), result: { id, text: 'ok' } };
    }
    if (name === 'ask_user') {
      this.emit('step', { tool: name, input, decision: 'auto' });
      this.emit('status', 'Waiting for your answer');
      const answer = await this.askUser(String(input.question || ''));
      return { result: { id, text: answer ? `The user answered: ${answer}` : 'The user gave no answer.' } };
    }

    // Moving the mouse yourself takes back control, as with a human assistant.
    if (await this.userTookOver()) {
      this.emit('status', 'Paused: you moved the mouse');
      const answer = await this.askUser('You moved the mouse, so I paused. Type "go" to let me continue, or tell me what to do instead.');
      if (!answer || !/^\s*(go|continue|yes|ok|resume)\b/i.test(answer)) {
        if (!answer) {
          this.stop();
          return { result: { id, text: 'The user took over and stopped the task.', isError: true } };
        }
        return { result: { id, text: `The user took over and said: ${answer}`, isError: true } };
      }
    }

    const verdict = classify(name, input, this.mode, { alwaysAllowed: this.alwaysAllowed });
    const announce = () => this.emit('step', { tool: name, input, decision: verdict.decision, reason: verdict.reason });
    // Steps that wait for approval are listed once they are allowed.
    if (verdict.decision !== 'confirm') announce();

    if (verdict.decision === 'block') {
      this.emit('result', { tool: name, ok: false, text: verdict.reason });
      return { result: { id, text: `Blocked: ${verdict.reason}`, isError: true } };
    }
    if (verdict.decision === 'confirm') {
      this.emit('status', 'Waiting for your approval');
      const answer = await this.approve({ tool: name, input, reason: verdict.reason });
      if (this.stopped) return { result: { id, text: 'Stopped by the user.', isError: true } };
      if (answer === 'allow-all' && input.consequential !== true) this.alwaysAllowed.add(name);
      if (answer === 'deny') {
        this.emit('result', { tool: name, ok: false, text: 'You declined this step.' });
        return { result: { id, text: 'The user declined this step. Do not try to get the same result another way.', isError: true } };
      }
      announce();
    }

    this.emit('status', describe(name, input));
    try {
      const out = await this.executor.run(name, input, { signal: this.controller.signal });
      this.emit('result', { tool: name, ok: true, text: out.text || '' });
      return { result: { id, text: out.text, image: out.image } };
    } catch (err) {
      this.emit('result', { tool: name, ok: false, text: err.message });
      return { result: { id, text: `Failed: ${err.message}`, isError: true } };
    }
  }

  finish(summary, reason) {
    this.emit('done', { summary, reason });
    return { summary, reason };
  }
}

function describe(tool, input) {
  switch (tool) {
    case 'screenshot': return 'Looking at the screen';
    case 'click': return `Clicking at ${input.x}, ${input.y}`;
    case 'type_text': return 'Typing';
    case 'press_keys': return `Pressing ${input.keys}`;
    case 'open_app': return `Opening ${input.name}`;
    case 'open_url': return 'Opening a link';
    case 'run_shell': return input.why || 'Running a command';
    case 'run_applescript': return input.why || 'Running a script';
    default: return tool.replace(/_/g, ' ');
  }
}

module.exports = { AgentRun, describe };
