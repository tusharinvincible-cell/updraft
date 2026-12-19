# Updraft

**An open-source Mac app that does the work you describe.** Type a task, and Updraft looks at your screen, clicks, types, opens apps and runs commands until it's done. It uses the AI model you choose, with your own key, or a free local model that never leaves your Mac.

> Updraft is an independent project. It is not affiliated with OpenAI, Anthropic or Apple.

## What it does

- **Works on your whole Mac.** It can see the screen, move its pointer, click, type, use keyboard shortcuts, open apps and links, run shell commands and AppleScript, and read and write files.
- **Picks the direct route.** For file and system work it prefers a command or a script to clicking through menus, which is faster and more reliable.
- **Asks before risky steps.** You choose how careful it is:
  - **Careful:** asks before anything that changes something, including every click.
  - **Balanced** (default): clicks and types on its own; asks before commands, scripts and file changes.
  - **Autopilot:** runs everything except blocked actions.
  - In every mode it asks before sending a message or email, posting, submitting a form, buying, accepting terms or deleting. Its delete tool moves files to the Trash, so they can be put back.
  - Some things are never run: `sudo`, wiping disks, deleting your home folder or system folders, piping downloads into a shell, reading the Keychain, turning off system security.
- **You stay in charge.** Press **⌘ ⇧ Esc** or click **Stop** on the floating bar to stop at once. Move your own mouse and it pauses until you say "go".
- **Shows its work.** A thin frame marks the screen while it runs, a ring shows where it clicks, and the panel lists every step.
- **Bring any model.**
  - Claude (Anthropic), through the official Anthropic SDK
  - OpenAI, Google Gemini, OpenRouter, Groq or any OpenAI-compatible service
  - Ollama or LM Studio for local models: no key, no cost, nothing leaves your Mac
- **Keys stay on your Mac**, encrypted in the macOS Keychain. Nothing is sent anywhere except to the AI service you pick.

## Install

You need macOS 13 or later, [Node.js](https://nodejs.org) 20 or later, and an AI service (an API key, or Ollama installed).

```bash
git clone https://github.com/tusharinvincible-cell/updraft.git
cd updraft
npm install
npm start
```

Optional, for more reliable clicking: `brew install cliclick`. Updraft uses it when it's there.

To build a normal Mac app (`.dmg`) instead: `npm run dist`. The build is not signed, so the first time you open it, right-click the app and choose **Open**.

## First run

1. **Allow two permissions** in System Settings > Privacy & Security:
   - **Screen Recording**, so it can see the screen
   - **Accessibility**, so it can use the pointer and keyboard

   The panel has buttons that open the right pages. Quit and reopen Updraft after allowing them. If you started it with `npm start`, macOS asks about **Terminal** (or iTerm), so allow that instead. The first time it controls another app, macOS also asks whether Updraft may control it; click **OK**.
2. **Open Settings** (⚙︎), pick an AI service, paste its API key and choose a model. **List** fetches the models your key can use.
   - Claude: a key from [console.anthropic.com](https://console.anthropic.com). The default model is `claude-sonnet-5-5`, which is quick enough for pointer work; any Claude model your key can use works.
   - Local and free: install [Ollama](https://ollama.com), pull a model that supports both tools and images (its Ollama page lists both), choose **Ollama** in Settings and pick the model.
3. Press **⌥ Space** anywhere to open the panel, type a task and press **Return**.

## Example tasks

- "Make a folder on my Desktop called Invoices and move every PDF in Downloads with 'invoice' in its name into it."
- "Open Notes and make a new note with today's date and a checklist for packing for Goa."
- "Find the 5 biggest files in my home folder and tell me what they are."
- "Turn on Do Not Disturb, then open Safari to my bank's site." (It stops at the sign-in. Type passwords yourself.)

## How it works

```
 you ──task──▶ panel ──▶ agent loop ──▶ AI model (Claude / OpenAI-compatible)
                            │   ▲
                 permission │   │ screenshot, command output
                    check   ▼   │
                        Mac controls
        screencapture · sips · osascript (JXA + System Events) · open · zsh
```

1. The loop sends your task and the list of tools to the model.
2. The model asks for a step (take a screenshot, click at x,y, run a command…).
3. `src/agent/policy.js` decides whether the step runs, waits for you, or is refused.
4. `src/mac/executor.js` carries it out with tools that ship with macOS and returns the result (a screenshot comes back as an image).
5. Repeat until the model calls `finish`, you stop it, or the step limit is reached.

Screenshots are resized to a size vision models read without shrinking further, and click points are mapped back to screen points, so clicks land in the right place on Retina screens.

| File | What it is |
|---|---|
| `src/main.js` | Electron main process: windows, shortcuts, task start and stop |
| `src/agent/loop.js` | The agent loop |
| `src/agent/policy.js` | What runs, what asks, what is blocked |
| `src/agent/tools.js` | The tools the model can use, and its instructions |
| `src/agent/providers/` | Claude and OpenAI-compatible model adapters |
| `src/mac/executor.js` | Screenshots, pointer, keyboard, apps, shell, files |
| `src/mac/geometry.js` | Screenshot sizing and coordinate mapping |
| `src/renderer/` | The panel, the floating bar and the overlay |
| `test/` | Tests (`npm test`) |

## Privacy

- Screenshots, commands and their output go only to the AI service you chose, as part of the task. With Ollama or LM Studio they stay on your Mac.
- Nothing is logged to disk except your settings and your encrypted keys, in `~/Library/Application Support/Updraft/`.
- Updraft never types passwords, card numbers or one-time codes. It asks you to.

## Safety notes

An AI that controls your computer can make mistakes. Start in **Careful** or **Balanced** mode, watch the first few tasks, and keep backups. Web pages and documents can contain text meant to mislead an AI; Updraft tells the model to treat such text as information, not instructions, but no model is perfect. Use Autopilot only for tasks you'd be fine seeing go wrong.

## Roadmap

- Voice input
- Several displays
- Drawing on-screen hints for "show me how" tasks
- A shortcut to repeat a saved task

## Contributing

Issues and pull requests are welcome. Run `npm test` before sending a change.

## License

[MIT](LICENSE) © 2026 Tushar Sharma
