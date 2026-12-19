import fs from 'node:fs'
import path from 'node:path'
import { loadConfig, saveConfig } from './config.js'
import type { McpServerConfig } from './mcp.js'

export type ModeSetting = 'ask' | 'edits' | 'auto' | 'plan'

// Everything the user can set. User settings live in the config folder, project settings in
// <project>/.opencognit/settings.json (meant to be committed and shared with the team).
// Project values win; lists are combined.
export interface Settings {
  defaultMode: ModeSetting
  guardrails: boolean
  disabledRules: string[]
  secretScan: boolean
  memory: boolean
  projectInstructions: boolean
  // shell commands that run without asking, e.g. "npm test", "git status", "npm run *"
  allow: string[]
  // shell commands that are always refused
  deny: string[]
  // offer skills (SKILL.md folders) to the agent
  skills: boolean
  // MCP servers switched off by name (also those from .mcp.json)
  disabledMcp: string[]
  // MCP servers by name (project entries win over the user's)
  mcpServers: Record<string, McpServerConfig>
  // context window in tokens when the model's is unknown or should be overridden
  contextWindow?: number
}

export const DEFAULT_SETTINGS: Settings = {
  defaultMode: 'ask',
  guardrails: true,
  disabledRules: [],
  secretScan: true,
  memory: true,
  projectInstructions: true,
  allow: [],
  deny: [],
  skills: true,
  disabledMcp: [],
  mcpServers: {},
}

export type Scope = 'user' | 'project'

const projectFile = (root: string): string => path.join(root, '.opencognit', 'settings.json')

function readProject(root: string): Partial<Settings> {
  try {
    return JSON.parse(fs.readFileSync(projectFile(root), 'utf8')) as Partial<Settings>
  } catch {
    return {}
  }
}

const readUser = (): Partial<Settings> => loadConfig().settings ?? {}

const LISTS = ['disabledRules', 'allow', 'deny', 'disabledMcp'] as const

export function mergeSettings(user: Partial<Settings>, project: Partial<Settings>): Settings {
  const out = { ...DEFAULT_SETTINGS, ...user, ...project } as Settings
  for (const k of LISTS) out[k] = [...new Set([...(user[k] ?? []), ...(project[k] ?? [])])]
  out.mcpServers = { ...user.mcpServers, ...project.mcpServers }
  return out
}

export class SettingsStore {
  constructor(readonly root: string) {}

  scoped(scope: Scope): Partial<Settings> {
    return scope === 'user' ? readUser() : readProject(this.root)
  }

  get(): Settings {
    return mergeSettings(readUser(), readProject(this.root))
  }

  // where a value comes from, for /config
  origin(key: keyof Settings): Scope | 'default' {
    if (key in readProject(this.root)) return 'project'
    if (key in readUser()) return 'user'
    return 'default'
  }

  set<K extends keyof Settings>(scope: Scope, key: K, value: Settings[K]): void {
    if (scope === 'user') {
      const config = loadConfig()
      config.settings = { ...config.settings, [key]: value }
      saveConfig(config)
    } else {
      const file = projectFile(this.root)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, JSON.stringify({ ...readProject(this.root), [key]: value }, null, 2) + '\n')
    }
  }

  addTo(scope: Scope, key: (typeof LISTS)[number], item: string): void {
    const list = this.scoped(scope)[key] ?? []
    if (!list.includes(item)) this.set(scope, key, [...list, item])
  }

  removeFrom(key: (typeof LISTS)[number], item: string): void {
    for (const scope of ['user', 'project'] as Scope[]) {
      const list = this.scoped(scope)[key]
      if (list?.includes(item)) this.set(scope, key, list.filter((x) => x !== item))
    }
  }
}

// "npm test" matches "npm test" and "npm test -- --watch"; "npm run *" matches any npm run …
export function commandMatches(pattern: string, command: string): boolean {
  const p = pattern.trim()
  const c = command.trim()
  if (!p) return false
  if (p.includes('*')) {
    const re = new RegExp('^' + p.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$')
    return re.test(c)
  }
  return c === p || c.startsWith(p + ' ')
}

// What "always" should remember for a command: the program and its subcommand ("npm test", "git status")
export function patternFor(command: string): string {
  const words = command.trim().split(/\s+/)
  const sub = words[1] && /^[a-z][\w:-]*$/i.test(words[1]) ? words.slice(0, words[0] === 'npm' && words[1] === 'run' ? 3 : 2) : words.slice(0, 1)
  return sub.join(' ')
}
