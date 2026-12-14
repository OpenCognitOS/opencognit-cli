# OpenCognit CLI

Coding agent for the terminal that asks first and remembers your project.

> **Status: early, private.** Not released yet. Interfaces and commands can change.

## What is different

- **Guardrails on every shell command.** Commands are unpacked before they are checked (`bash -c`, `eval`, `$(…)`, chains, obfuscated forms), so a force push hidden inside a script still asks first. Destructive commands like `git reset --hard` or `rm -rf ~` are blocked outright.
- **Secret scan before commits.** A commit that would include a key, a token or an `.env` file is stopped, with the finding shown.
- **Project memory.** The agent saves short, lasting notes about your project (`/init`, or as it learns) and reads them at the start of every session. Notes live in your config folder, never in the repo.
- **Any model.** Gemini, OpenRouter, Groq, DeepSeek, Anthropic, OpenAI, Mistral, Z.ai, Moonshot, Cerebras, or local models through Ollama. Bring your own key, several have a free tier.
- **No telemetry.** Nothing is sent anywhere except to the model provider you choose.

## Try it from source

```bash
npm install
npm run build
node dist/cli.js                  # or: npm link, then `opencognit`
```

On first start it asks for a provider, a key and a model, and lists the provider's models live.
Free to start: **Google Gemini API** (free tier; Google may use free-tier prompts to improve its products),
**OpenRouter** (free models with a daily limit), **Groq** (free tier), or **Ollama** (local, nothing leaves your machine).
Keys are saved only on your computer (`keys.json` in the config folder, readable only by you);
environment variables like `GEMINI_API_KEY` always win.

```
opencognit                         start in the current folder
opencognit "fix the failing test"  start with a first task
opencognit -p "explain src/app.ts" one task, no interface
opencognit --model ollama/qwen3-coder
```

Type `/` in the session for the command menu:

| Command | What it does |
|---|---|
| `/init` | look around and save what matters about this project |
| `/model` | switch provider or model (the conversation stays) |
| `/mode` | how much it may do without asking (also `⇧Tab`) |
| `/resume` | continue an earlier conversation in this project |
| `/undo` | put back the files the agent changed in its last task |
| `/diff` · `/review` · `/commit` | see, review and commit the changes (secret scan included) |
| `/compact` | summarize the conversation to free up context |
| `/context` | how full the context window is and what fills it (bar in the status line, auto-summary above 85 %) |
| `/skills` · `/mcp` | skills (SKILL.md folders) and MCP servers the agent can use |
| `/memory` · `/forget` | what it remembers, remove a note |
| `/rules` · `/cost` · `/clear` · `/help` · `/exit` | |

Keys: `↑↓` earlier prompts · `\` + `Enter` new line · `Esc` interrupt · `Ctrl+C` twice to quit.

## Skills and MCP

- **Skills**: folders with a `SKILL.md` in `.opencognit/skills/`, `.agents/skills/` or `.claude/skills/` (project) and the same under your home folder. The agent sees only the descriptions and loads a skill when a task matches.
- **MCP servers**: in `.mcp.json` (same format as Claude Code) or under `"mcpServers"` in `.opencognit/settings.json`. Local servers (`command`, `args`, `env`) and remote ones (`url`, `headers`). Each use asks first unless allowed; apps can hand over their servers over ACP.

## Approval modes

| Mode | Edits | Shell commands | Guardrail matches |
|---|---|---|---|
| asks before edits (default) | ask | ask | ask, or blocked |
| edits allowed | run | ask | ask, or blocked |
| runs without asking | run | run | ask, or blocked |

Guardrail approvals can be allowed for good per project (`a` in the approval box).

## Development

```bash
npm test          # unit tests (vitest)
npm run typecheck
npm run dev       # run from source with tsx
OPENCOGNIT_MOCK=script.json node dist/cli.js   # scripted model for demos and tests
```

The guardrail rules, command unpacking and secret scan in `src/guard/` are shared with the [OpenCognit](https://opencognit.com) desktop app.

## License

MIT
