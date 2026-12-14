import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

// Where opencognit keeps its settings, memory and sessions (never inside the project)
export function configDir(): string {
  if (process.env.OPENCOGNIT_HOME) return process.env.OPENCOGNIT_HOME
  if (process.platform === 'win32') return path.join(process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), 'opencognit-cli')
  return path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config'), 'opencognit-cli')
}

export type ProviderKind = 'anthropic' | 'openai'

export interface ProviderPreset {
  kind: ProviderKind
  label: string
  baseURL?: string
  // environment variable that holds the key; none for local servers
  keyEnv?: string
  // used when the model is given as just the provider name
  defaultModel?: string
}

// Built-in providers. Anything that speaks the OpenAI chat API can be added in config.json.
export const PRESETS: Record<string, ProviderPreset> = {
  deepseek: { kind: 'openai', label: 'DeepSeek API', baseURL: 'https://api.deepseek.com', keyEnv: 'DEEPSEEK_API_KEY', defaultModel: 'deepseek-chat' },
  anthropic: { kind: 'anthropic', label: 'Anthropic API', keyEnv: 'ANTHROPIC_API_KEY', defaultModel: 'claude-opus-5-5' },
  openai: { kind: 'openai', label: 'OpenAI API', keyEnv: 'OPENAI_API_KEY' },
  openrouter: { kind: 'openai', label: 'OpenRouter', baseURL: 'https://openrouter.ai/api/v1', keyEnv: 'OPENROUTER_API_KEY' },
  mistral: { kind: 'openai', label: 'Mistral API', baseURL: 'https://api.mistral.ai/v1', keyEnv: 'MISTRAL_API_KEY' },
  zai: { kind: 'openai', label: 'Z.ai API', baseURL: 'https://api.z.ai/api/paas/v4', keyEnv: 'ZAI_API_KEY' },
  moonshot: { kind: 'openai', label: 'Moonshot API', baseURL: 'https://api.moonshot.ai/v1', keyEnv: 'MOONSHOT_API_KEY' },
  ollama: { kind: 'openai', label: 'Ollama', baseURL: 'http://localhost:11434/v1' },
}

export interface Config {
  // "provider/model", e.g. "deepseek/deepseek-chat" or "ollama/qwen3-coder"
  model?: string
  providers?: Record<string, ProviderPreset>
  // guardrail rules the user allowed for good, per project root
  allowedRules?: Record<string, string[]>
}

export function loadConfig(): Config {
  try {
    return JSON.parse(fs.readFileSync(path.join(configDir(), 'config.json'), 'utf8')) as Config
  } catch {
    return {}
  }
}

export function saveConfig(config: Config): void {
  fs.mkdirSync(configDir(), { recursive: true })
  fs.writeFileSync(path.join(configDir(), 'config.json'), JSON.stringify(config, null, 2) + '\n')
}

export interface ModelChoice {
  provider: string
  preset: ProviderPreset
  model: string
  apiKey?: string
}

// Pick the model: --model, then OPENCOGNIT_MODEL, then config, then the first provider with a key
export function resolveModel(config: Config, wanted?: string): ModelChoice | { error: string } {
  const presets = { ...PRESETS, ...config.providers }
  const spec = wanted ?? process.env.OPENCOGNIT_MODEL ?? config.model
  const pick = (provider: string, model?: string): ModelChoice | { error: string } => {
    const preset = presets[provider]
    if (!preset) return { error: `Unknown provider “${provider}”. Known: ${Object.keys(presets).join(', ')}` }
    const name = model || preset.defaultModel
    if (!name) return { error: `Name a model for ${preset.label}, e.g. ${provider}/<model>` }
    const apiKey = preset.keyEnv ? process.env[preset.keyEnv] : undefined
    if (preset.keyEnv && !apiKey) return { error: `Set ${preset.keyEnv} to use ${preset.label}` }
    return { provider, preset, model: name, apiKey }
  }
  if (spec) {
    const slash = spec.indexOf('/')
    return slash < 0 ? pick(spec) : pick(spec.slice(0, slash), spec.slice(slash + 1))
  }
  for (const [id, p] of Object.entries(presets)) {
    if (p.keyEnv && process.env[p.keyEnv] && p.defaultModel) return pick(id)
  }
  return { error: 'No model set up yet. Set DEEPSEEK_API_KEY or ANTHROPIC_API_KEY, or run with --model provider/model' }
}

// Stable folder name for a project (memory, sessions, allowed rules)
export function projectKey(root: string): string {
  const base = path.basename(root).replace(/[^\w.-]/g, '_').slice(0, 40) || 'root'
  return `${base}-${crypto.createHash('sha256').update(root).digest('hex').slice(0, 10)}`
}
