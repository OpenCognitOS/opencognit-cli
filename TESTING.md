# Testing

Four layers, from fast and free to slow and real. The first three run on every push (CI on Linux,
Windows and macOS); the fourth runs real models and is started by hand.

| Layer | Command | What it covers | Model |
|---|---|---|---|
| Unit | `npm test` | guardrails, unpacking, secret scan, protections, settings, memory, sessions, tools, the agent loop, ACP, skills, MCP, UI parts | scripted |
| End to end | `npm run build && npm run test:e2e` | the built `dist/cli.js` as a process: arguments, `-p`, approvals refused, blocked commands, ACP over stdio | scripted |
| Lint and types | `npm run lint` · `npm run typecheck` | | |
| Real models | `npm run build && npm run eval -- --models a/b,c/d` | fixed tasks in throwaway repos: find a file, fix a bug, add a feature and test it, commit without leaking a secret | real, costs tokens |

## Scripted model

`OPENCOGNIT_MOCK=script.json` replaces the model with a list of turns, answered one after another:

```json
[
  { "text": "I'll fix it.", "toolCalls": [{ "name": "edit_file", "input": { "path": "app.js", "old_text": "a - b", "new_text": "a + b" } }] },
  { "text": "Done." }
]
```

Unit and end-to-end tests use it, and so do the README screenshots.

## Real-model eval

Models behave differently: how they call tools, how they read errors, whether they stop. The eval is how
we see that, and how the CLI gets better over time.

- Run it after changing the system prompt, a tool, or a provider, and before a release.
- Compare with earlier runs in `eval-results/` (one JSON file per run, not committed).
- A task that fails for one model but not others usually points at the provider layer or a tool description.
- It uses your keys from the config folder in a separate, temporary home, so it leaves no memory or sessions behind.

```bash
npm run build
npm run eval -- --models gemini/gemini-2.5-flash,deepseek/deepseek-chat
npm run eval -- --models ollama/qwen3-coder --tasks fix-bug
```

Add tasks in `scripts/eval.mjs`: files to start with, a prompt, and a check of the result.
