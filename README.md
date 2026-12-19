<div align="center">

<img src="docs/images/logo.png" width="88" alt="OpenCognit logo">

# OpenCognit CLI

**A coding agent for the terminal that asks first and remembers your project.**

Any model, your own key, no telemetry. Every shell command is unpacked and checked before it runs,
commits are scanned for secrets, and the agent keeps short notes about your project between sessions.

[![License: MIT](https://img.shields.io/badge/license-MIT-d8b46a)](LICENSE)
[![Status: preview](https://img.shields.io/badge/status-preview-d8b46a)](#status)
[![Node 22+](https://img.shields.io/badge/node-22%2B-d8b46a)](package.json)
[![Discord](https://img.shields.io/badge/Discord-join%20us-5865F2?logo=discord&logoColor=white)](https://discord.gg/xASbhwdaS)
[![Website](https://img.shields.io/badge/website-opencognit.com-d8b46a)](https://opencognit.com)

**[Get started](#get-started)** · [Commands](#commands) · [Settings](#settings) · [Skills and MCP](#skills-and-mcp) · [In OpenCognit and editors](#in-opencognit-and-editors)

</div>

<img src="docs/images/hero.png" alt="OpenCognit CLI adding a field, then asking before a git push hidden inside bash -c">

> <a id="status"></a>**Status: preview.** Version 0.1. Commands and settings can still change.

## Contents

- [What is different](#what-is-different)
- [Get started](#get-started)
- [Working with it](#working-with-it)
- [Commands](#commands)
- [Approvals and guardrails](#approvals-and-guardrails)
- [Settings](#settings)
- [Skills and MCP](#skills-and-mcp)
- [Memory, sessions and context](#memory-sessions-and-context)
- [In OpenCognit and editors](#in-opencognit-and-editors)
- [Command line](#command-line)
- [Privacy](#privacy)
- [Development](#development)

## What is different

| | |
|---|---|
| **Guardrails on every command** | Commands are unpacked before they are checked: `bash -c`, `eval`, `$(…)`, chains and encoded forms. A `git push` hidden in a script still asks; `git reset --hard` or `rm -rf ~` are blocked. 20 rules, each one can be switched off. |
| **Secret scan before commits** | A commit that would take a key, a token or an `.env` file along is stopped, with the finding shown. |
| **Project memory** | The agent saves short, lasting notes (how tests run, where things live) and reads them at the start of every session. They live in your config folder, never in the repository. |
| **Any model** | Gemini, OpenRouter, Groq, Ollama, DeepSeek, Anthropic, OpenAI, Mistral, Z.ai, Moonshot, Cerebras. Several have a free tier; Ollama runs fully local. |
| **Undo** | `/undo` puts back every file the agent changed in its last task, including new files. |
| **No telemetry** | Nothing is sent anywhere except to the model provider you choose. |

<img src="docs/images/secret.png" alt="The secret scan stops a commit that would include a Stripe key; the agent adds the file to .gitignore and commits the rest">

## Get started

```bash
# Linux and macOS
curl -fsSL https://opencognit.com/install.sh | sh

# Windows (PowerShell)
irm https://opencognit.com/install.ps1 | iex

# or with npm (Node.js 22+)
npm install -g opencognit
```

From source:

```bash
git clone https://github.com/OpenCognitOS/opencognit-cli
cd opencognit-cli
npm install
npm run build
npm link            # makes `opencognit` available everywhere
```

Then, in any project:

```bash
cd ~/code/my-project
opencognit
```

On first start it asks for a provider, an API key and a model, and lists the provider's models live.
To start for free:

| Provider | |
|---|---|
| **Google Gemini API** | free tier; Google may use free-tier prompts to improve its products |
| **OpenRouter** | free models with a daily limit |
| **Groq** | free tier, fast |
| **Ollama** · **LM Studio** · **llama.cpp** | run on your machine, nothing leaves it |

Keys are saved only on your computer (`keys.json` in the config folder, readable only by you).
Environment variables like `GEMINI_API_KEY` always win. Change provider or model any time with `/model`.

<img src="docs/images/welcome.png" alt="The welcome screen on the first start in a project">

## Working with it

Type a task. The agent reads and searches the project, then asks before it edits a file or runs a command.
Each step gets one line: a white dot for what the agent says, green for a step that worked, red for one that
failed. Reading and searching fold into one grey line.

For work with several steps the agent keeps a todo list above the prompt and ticks items off as it goes.
Image paths dropped into the terminal are attached like `@` mentions. Broad searches across many files or
long docs go to a read-only helper with its own context, so they do not fill the conversation.

| Key | |
|---|---|
| `/` | command menu, filters as you type |
| `@` | file menu: `@src/form.tsx` attaches the file, `@docs/` lists a folder, `@shot.png` sends the picture |
| `⇧Tab` | how much it may do without asking |
| `↑` `↓` | earlier prompts |
| `\` then `Enter` | new line in the prompt |
| `Esc` | interrupt the agent, close a menu |
| `Ctrl+C` twice | quit |

<img src="docs/images/menu.png" alt="The command menu opens when you type a slash">

## Commands

| Command | |
|---|---|
| `/init` | look around and save what matters about this project |
| `/model` | switch provider or model, the conversation stays |
| `/config` | all settings, for this project or just for you |
| `/mode` | asks before edits · edits allowed · runs without asking · plans first |
| `/allow <command>` · `/deny <command>` | let a command run without asking, or always refuse it |
| `/resume` | continue an earlier conversation in this project |
| `/undo` | put back the files the agent changed in its last task |
| `/diff` · `/review` · `/commit` | see, review and commit the changes (secret scan included) |
| `/compact` | summarize the conversation to free up context |
| `/context` | how full the context window is, and what fills it |
| `/skills` · `/mcp` | skills and MCP servers the agent can use |
| `/memory` · `/forget <n>` | what it remembers, remove a note |
| `/export [file]` | save the conversation as Markdown |
| `/rules` · `/cost` · `/clear` · `/help` · `/exit` | |

**Your own commands**: a Markdown file in `.opencognit/commands/` (or `~/.config/opencognit/commands/`) becomes
a slash command; its text is the prompt, `$ARGUMENTS` and `$1` … `$9` take what you type after the name.
`review/pr.md` becomes `/review:pr`. Commands in `.claude/commands/` work as they are.

## Approvals and guardrails

| Mode | Edits | Shell commands | Guardrail matches |
|---|---|---|---|
| asks before edits (default) | ask | ask | ask, or blocked |
| edits allowed | run | ask | ask, or blocked |
| runs without asking | run | run | ask, or blocked |
| plans first | refused | refused | – |

- **Plan mode** lets the agent read and search, then present a plan. `y` starts it asking before edits,
  `a` starts it with edits allowed, `n` keeps planning.
- **Web pages** (`web_fetch`) are read only after you allow the site, once or for the session.
- **`a` in an approval** remembers the command for this project (`npm test` will not ask again), or the
  guardrail rule, or the MCP tool.
- **Blocked** commands never run and the agent is told not to work around them.
- **The secret scan** runs before every commit, whatever the mode.

## Settings

`/config` shows every setting. Tab chooses where a change is saved: **for this project** in
`.opencognit/settings.json` (commit it, so the team shares it) or **just for you** in your config folder.
Project values win; lists are combined.

<img src="docs/images/config.png" alt="The settings screen">

```json
{
  "defaultMode": "ask",
  "allow": ["npm test", "npm run *", "git status"],
  "deny": ["curl"],
  "disabledRules": ["approval-git-push"],
  "secretScan": true,
  "memory": true,
  "skills": true,
  "contextWindow": 128000
}
```

## Skills and MCP

**Skills** are folders with a `SKILL.md` (front matter with `name` and `description`). opencognit looks in
`.opencognit/skills/`, `.agents/skills/` and `.claude/skills/`, in the project and in your home folder, so
skills you already use with other CLIs work here too. The agent sees only the descriptions and loads a skill
when a task matches.

**MCP servers** add tools: databases, GitHub, browsers and more. Put them in `.mcp.json` (same format as
Claude Code) or under `"mcpServers"` in `.opencognit/settings.json`:

```json
{
  "mcpServers": {
    "github": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"], "env": { "GITHUB_TOKEN": "…" } },
    "docs": { "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer …" } }
  }
}
```

Servers connect in the background; `/mcp` shows each one with its tools or its error. Every tool call asks
first until you allow it.

## Memory, sessions and context

- **Memory**: `/init` lets the agent learn the project; it also saves notes as it works. `/memory` lists
  them, `/forget` removes one. `AGENTS.md` and `CLAUDE.md` in the project are read as instructions.
- **Sessions** are saved after every task. `/resume` picks one up again.
- **Context**: the status line shows how full the context window is. Above 85 % the conversation is
  summarized before the next task, so an answer does not stop halfway.

Everything lives in `~/.config/opencognit-cli` (`%APPDATA%\opencognit-cli` on Windows), never in your project.

## In OpenCognit and editors

opencognit speaks the [Agent Client Protocol](https://agentclientprotocol.com):

```bash
opencognit --acp
```

The [OpenCognit](https://opencognit.com) desktop app runs it as an agent in a terminal or as a conversation
with approval buttons, and hands over its own tools. Over ACP it also offers the modes (plan mode included),
sends the todo list as a plan, takes images and lists your own slash commands. Editors with ACP support, like Zed, can use it the same way.

## Command line

```text
opencognit [task]                         start, optionally with a first task
opencognit -p "task"                      one task without the interface, print the answer
opencognit -p "task" --yes                same, edits and commands allowed (guardrails still apply)
opencognit -p "task" --output-format json one JSON result; stream-json prints every event as a line
opencognit --permission-mode plan         start in plan mode (also ask, edits, auto)
opencognit --model ollama/qwen3-coder     pick the model
opencognit --resume <id>                  continue a saved conversation
opencognit --acp                          Agent Client Protocol on stdio
```

## Privacy

No telemetry and no account. Your prompts and code go only to the model provider you chose, with your key.
Memory, sessions, settings and keys stay on your machine.

## Development

```bash
npm test            # unit tests (vitest)
npm run typecheck
npm run dev         # run from source with tsx
OPENCOGNIT_MOCK=script.json opencognit   # scripted model for tests and demos
```

The screenshots in this README come from the real CLI, driven by a scripted model in a demo project.
The guardrail rules, command unpacking and secret scan in `src/guard/` are shared with the OpenCognit desktop app.

## License

[MIT](LICENSE)
