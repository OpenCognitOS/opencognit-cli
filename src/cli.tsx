#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { render } from 'ink'
import { Agent, MODE_LABEL, MODES, type Mode } from './agent.js'
import { OUTPUT_FORMATS, printRun, type OutputFormat } from './print.js'
import { loadConfig, modelChoices, rememberModel, resolveModel, saveConfig } from './config.js'
import { DEFAULT_GUARDRAILS } from './guard/guardrails.js'
import { gitBranch, Memory, projectRoot } from './memory.js'
import { createProvider } from './providers/index.js'
import { History, Sessions } from './sessions.js'
import { SettingsStore } from './settings.js'
import { runAcp } from './acp.js'
import { knownContextWindow } from './context.js'
import { McpHub, readMcpJson, type McpServerConfig } from './mcp.js'
import { App } from './ui/App.js'
import type { StartInfo } from './ui/StartBox.js'

// package.json is always part of the npm package, one folder above dist (and src)
export const VERSION: string = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version

const HELP = `opencognit ${VERSION}: coding agent that asks first and remembers your project

Usage
  opencognit [task]              start, optionally with a first task
  opencognit -p "task"           run one task without the interface and print the answer
                                 @file in a task attaches the file, @folder/ lists it, image paths attach the picture
  opencognit --model deepseek/deepseek-chat

Models
  gemini/…  openrouter/…  groq/…  ollama/…  ollamacloud/…  lmstudio/…  llamacpp/…  deepseek/…  anthropic/…  openai/…  mistral/…  zai/…  moonshot/…  cerebras/…
  On first start opencognit asks for a provider and key. Keys can also come from
  GEMINI_API_KEY, DEEPSEEK_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY and so on.
  Set a default with OPENCOGNIT_MODEL or "model" in the config file.

Options
  -m, --model <provider/model>   model to use
  -p, --print                    one task, no interface (edits and commands are refused unless --yes)
      --acp                      speak the Agent Client Protocol on stdio (for apps and editors)
  -r, --resume <id>              continue a saved conversation
      --session-id <id>          use this id for the conversation (apps that track sessions)
      --append-system-prompt-file <file>  extra instructions for the agent
  -y, --yes                      with --print: allow edits and commands (guardrails still apply)
      --output-format <format>   with --print: text (default), json (one result object) or stream-json (events as JSON lines)
      --permission-mode <mode>   start in ask, edits, auto or plan (plan: research and plan, change nothing)
  -v, --version                  version
  -h, --help                     this help`

interface Args {
  model?: string
  print: boolean
  yes: boolean
  prompt: string
  help: boolean
  version: boolean
  acp: boolean
  sessionId?: string
  resume?: string
  appendFile?: string
  format: OutputFormat
  mode?: Mode
}

function fail(message: string): never {
  console.error(message)
  process.exit(2)
}

function parse(argv: string[]): Args {
  const out: Args = { print: false, yes: false, prompt: '', help: false, version: false, acp: false, format: 'text' }
  const rest: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '-m' || a === '--model') out.model = argv[++i]
    else if (a.startsWith('--model=')) out.model = a.slice(8)
    else if (a === '-p' || a === '--print') out.print = true
    else if (a === '-y' || a === '--yes') out.yes = true
    else if (a === '-h' || a === '--help') out.help = true
    else if (a === '-v' || a === '--version') out.version = true
    else if (a === '--acp' || a === 'acp') out.acp = true
    else if (a === '--session-id') out.sessionId = argv[++i]
    else if (a === '--resume' || a === '-r') out.resume = argv[++i]
    else if (a === '--append-system-prompt-file') out.appendFile = argv[++i]
    else if (a === '--output-format') {
      const f = argv[++i] as OutputFormat
      if (!OUTPUT_FORMATS.includes(f)) fail(`--output-format takes ${OUTPUT_FORMATS.join(', ')}`)
      out.format = f
    } else if (a === '--permission-mode' || a === '--mode') {
      const m = argv[++i] as Mode
      if (!MODES.includes(m)) fail(`${a} takes ${MODES.join(', ')}`)
      out.mode = m
    }
    else rest.push(a)
  }
  out.prompt = rest.join(' ').trim()
  return out
}

// The OpenCognit app gives every terminal it starts its own session variables
export const insideOpenCognit = (): boolean => Boolean(process.env.OPENCOGNIT_SESSION_ID || process.env.OPENCOGNIT_CLI || process.env.OPENCOGNIT_GUARD)

// MCP servers for a project: Claude Code's .mcp.json, then the settings (project entries win)
export function mcpConfigs(root: string, settings: SettingsStore): Record<string, { config: McpServerConfig; source: string }> {
  const out: Record<string, { config: McpServerConfig; source: string }> = {}
  for (const [name, config] of Object.entries(readMcpJson(root))) out[name] = { config, source: '.mcp.json' }
  for (const [name, config] of Object.entries(settings.get().mcpServers)) out[name] = { config, source: 'settings' }
  for (const name of settings.get().disabledMcp) if (out[name]) out[name] = { ...out[name], config: { ...out[name].config, disabled: true } }
  return out
}

const home = (p: string): string => (p.startsWith(os.homedir()) ? '~' + p.slice(os.homedir().length) : p)

async function main(): Promise<void> {
  const args = parse(process.argv.slice(2))
  if (args.help) return void console.log(HELP)
  if (args.version) return void console.log(VERSION)

  const config = loadConfig()
  // context window: setting, then what the provider reported, then the known table
  const windowFor = (spec: string, model: string, settings: SettingsStore): number | null =>
    settings.get().contextWindow ?? config.contextWindows?.[spec] ?? knownContextWindow(model)
  let extra = ''
  if (args.appendFile) {
    try {
      extra = fs.readFileSync(args.appendFile, 'utf8')
    } catch {
      console.error(`Could not read ${args.appendFile}`)
    }
  }

  // Driven by an app over the Agent Client Protocol (stdin/stdout carry JSON-RPC, nothing else)
  if (args.acp) {
    await runAcp({
      input: process.stdin,
      output: process.stdout,
      version: VERSION,
      sessionsFor: (dir) => new Sessions(projectRoot(dir)),
      modelChoices: (current) => modelChoices(config, current),
      createAgent: async (dir, model, servers) => {
        const choice = resolveModel(config, model ?? args.model)
        if ('error' in choice && !process.env.OPENCOGNIT_MOCK)
          return { error: `${choice.error} Open \`opencognit\` in a terminal once to pick a provider and key.` }
        const r = projectRoot(dir)
        const picked = choice as Exclude<typeof choice, { error: string }>
        const store = new SettingsStore(r)
        const a = new Agent(createProvider(picked), dir, r, new Memory(r), config, store)
        a.extraInstructions = extra
        a.contextWindow = picked.model ? windowFor(`${picked.provider}/${picked.model}`, picked.model, store) : null
        // servers from the settings plus those the app hands over (its own tools among them)
        a.mcp = new McpHub(dir, VERSION)
        await a.mcp.start({ ...mcpConfigs(r, store), ...servers })
        return a
      },
    })
    return
  }

  const cwd = process.cwd()
  const root = projectRoot(cwd)
  const memory = new Memory(root)
  const settings = new SettingsStore(root)
  const choice = resolveModel(config, args.model)
  const agent = 'error' in choice && !process.env.OPENCOGNIT_MOCK ? null : new Agent(createProvider(choice as Exclude<typeof choice, { error: string }>), cwd, root, memory, config, settings)
  const hub = new McpHub(cwd, VERSION)
  void hub.start(mcpConfigs(root, settings))
  if (agent) {
    agent.extraInstructions = extra
    agent.mcp = hub
    agent.contextWindow = 'error' in choice ? (settings.get().contextWindow ?? null) : windowFor(`${choice.provider}/${choice.model}`, choice.model, settings)
  }
  // the app starts each terminal with its own session id (--session-id) and resumes it (--resume)
  const sessions = new Sessions(root)
  const wanted = args.resume ?? args.sessionId
  const resumed = wanted ? sessions.load(wanted) : null
  if (agent && resumed) agent.messages = resumed.messages
  if (agent && args.mode) agent.mode = args.mode

  if (args.print) {
    if (!agent) {
      console.error((choice as { error: string }).error)
      process.exit(2)
    }
    if (!args.prompt) {
      console.error('Give the task after -p.')
      process.exit(2)
    }
    if (args.yes && !args.mode) agent.mode = 'auto'
    // without the interface nobody can answer: guardrail approvals are refused, the rest follows --yes
    const code = await printRun(agent, args.prompt, {
      format: args.format,
      yes: args.yes,
      out: (t) => void process.stdout.write(t),
      err: (t) => void process.stderr.write(t),
    })
    await hub.close()
    process.exit(code)
  }

  const notes = memory.notes()
  const info: StartInfo = {
    version: VERSION,
    model: agent ? agent.provider.model : null,
    provider: agent ? agent.provider.label : null,
    error: 'error' in choice && !agent ? choice.error : null,
    folder: home(cwd),
    branch: gitBranch(cwd),
    notes: notes.length,
    lastNote: notes.at(-1)?.text ?? null,
    rules: agent?.ruleCount ?? DEFAULT_GUARDRAILS.length,
    mode: MODE_LABEL[agent?.mode ?? 'ask'],
    // The big welcome box only for a first start in a plain terminal. Inside OpenCognit the tile already
    // shows name and logo, so the header stays as small as other CLIs keep theirs.
    compact: insideOpenCognit() || notes.length > 0 || sessions.list(1).length > 0,
  }
  // /model and the first-run setup: switch to another model, keep the conversation
  const connect = (spec: string, previous: Agent | null): Agent | { error: string } => {
    const next = resolveModel(config, spec)
    if ('error' in next) return next
    config.model = spec
    rememberModel(config, spec)
    saveConfig(config)
    const fresh = new Agent(createProvider(next), cwd, root, memory, config, settings)
    fresh.extraInstructions = extra
    fresh.mcp = hub
    fresh.contextWindow = windowFor(spec, next.model, settings)
    if (previous) {
      fresh.messages = previous.messages
      fresh.mode = previous.mode
    }
    return fresh
  }
  const app = render(<App initialAgent={agent} info={info} connect={connect} sessions={sessions} history={new History()} settings={settings} session={wanted ? { id: wanted, started: resumed?.started, title: resumed?.title, turns: resumed?.messages.filter((m) => m.role === 'user').length ?? 0 } : undefined} firstPrompt={args.prompt || undefined} />, { exitOnCtrlC: false })
  await app.waitUntilExit()
  await hub.close()
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})

export { path }
