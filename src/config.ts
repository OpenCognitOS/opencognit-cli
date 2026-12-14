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
  // short hint in the setup list, e.g. "free tier"
  tag?: string
  // where to create a key
  keyUrl?: string
  // shown before choosing it, e.g. how the provider may use prompts
  caution?: string
}

// Built-in providers. Anything that speaks the OpenAI chat API can be added in config.json.
export const PRESETS: Record<string, ProviderPreset> = {
  gemini: {
    kind: 'openai',
    label: 'Google Gemini API',
    baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    keyEnv: 'GEMINI_API_KEY',
    tag: 'free tier',
    keyUrl: 'https://aistudio.google.com/apikey',
    caution: 'On the free tier Google may use your prompts to improve its products.',
  },
  openrouter: {
    kind: 'openai',
    label: 'OpenRouter',
    baseURL: 'https://openrouter.ai/api/v1',
    keyEnv: 'OPENROUTER_API_KEY',
    tag: 'free models, daily limit',
    keyUrl: 'https://openrouter.ai/keys',
  },
  groq: { kind: 'openai', label: 'Groq', baseURL: 'https://api.groq.com/openai/v1', keyEnv: 'GROQ_API_KEY', tag: 'free tier, fast', keyUrl: 'https://console.groq.com/keys' },
  ollama: { kind: 'openai', label: 'Ollama', baseURL: 'http://localhost:11434/v1', tag: 'local, free, nothing leaves your machine' },
  ollamacloud: {
    kind: 'openai',
    label: 'Ollama Cloud',
    baseURL: 'https://ollama.com/v1',
    keyEnv: 'OLLAMA_API_KEY',
    tag: 'large open models, hosted',
    keyUrl: 'https://ollama.com/settings/keys',
  },
  lmstudio: { kind: 'openai', label: 'LM Studio', baseURL: 'http://localhost:1234/v1', tag: 'local, free' },
  llamacpp: { kind: 'openai', label: 'llama.cpp server', baseURL: 'http://localhost:8080/v1', tag: 'local, free' },
  deepseek: {
    kind: 'openai',
    label: 'DeepSeek API',
    baseURL: 'https://api.deepseek.com',
    keyEnv: 'DEEPSEEK_API_KEY',
    defaultModel: 'deepseek-chat',
    tag: 'low cost',
    keyUrl: 'https://platform.deepseek.com/api_keys',
  },
  anthropic: { kind: 'anthropic', label: 'Anthropic API', keyEnv: 'ANTHROPIC_API_KEY', defaultModel: 'claude-opus-5-5', keyUrl: 'https://console.anthropic.com/settings/keys' },
  openai: { kind: 'openai', label: 'OpenAI API', keyEnv: 'OPENAI_API_KEY', keyUrl: 'https://platform.openai.com/api-keys' },
  mistral: { kind: 'openai', label: 'Mistral API', baseURL: 'https://api.mistral.ai/v1', keyEnv: 'MISTRAL_API_KEY', keyUrl: 'https://console.mistral.ai/api-keys' },
  zai: { kind: 'openai', label: 'Z.ai API', baseURL: 'https://api.z.ai/api/paas/v4', keyEnv: 'ZAI_API_KEY' },
  moonshot: { kind: 'openai', label: 'Moonshot API', baseURL: 'https://api.moonshot.ai/v1', keyEnv: 'MOONSHOT_API_KEY' },
  cerebras: { kind: 'openai', label: 'Cerebras', baseURL: 'https://api.cerebras.ai/v1', keyEnv: 'CEREBRAS_API_KEY', tag: 'fast', keyUrl: 'https://cloud.cerebras.ai' },
}

// Keys entered in the setup live in their own file, readable only by the user.
// An environment variable always wins over a saved key.
const keysFile = (): string => path.join(configDir(), 'keys.json')

export function loadKeys(): Record<string, string> {
  try {
    return JSON.parse(fs.readFileSync(keysFile(), 'utf8')) as Record<string, string>
  } catch {
    return {}
  }
}

export function saveKey(provider: string, key: string): void {
  fs.mkdirSync(configDir(), { recursive: true })
  const keys = { ...loadKeys(), [provider]: key }
  fs.writeFileSync(keysFile(), JSON.stringify(keys, null, 2) + '\n', { mode: 0o600 })
  fs.chmodSync(keysFile(), 0o600)
}

// Forget a saved key (an environment variable still wins)
export function removeKey(provider: string): boolean {
  const keys = loadKeys()
  if (!(provider in keys)) return false
  delete keys[provider]
  fs.writeFileSync(keysFile(), JSON.stringify(keys, null, 2) + '\n', { mode: 0o600 })
  return true
}

export function keyFor(provider: string, preset: ProviderPreset): string | undefined {
  return (preset.keyEnv ? process.env[preset.keyEnv] : undefined) || loadKeys()[provider] || undefined
}

export interface Config {
  // "provider/model", e.g. "deepseek/deepseek-chat" or "ollama/qwen3-coder"
  model?: string
  // models picked before, newest first (offered in an app's model menu)
  recentModels?: string[]
  providers?: Record<string, ProviderPreset>
  // guardrail rules the user allowed for good, per project root
  allowedRules?: Record<string, string[]>
  // context window per "provider/model", as the provider reported it in the model list
  contextWindows?: Record<string, number>
  // user-wide settings (see settings.ts)
  settings?: Partial<import('./settings.js').Settings>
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

// Models to offer in a picker: the current one, recently used ones, and the default of every provider
// that has a key. Ids are "provider/model" specs, as resolveModel takes them.
export function modelChoices(config: Config, current?: string): { id: string; name: string }[] {
  const presets = { ...PRESETS, ...config.providers }
  const out = new Map<string, string>()
  const add = (spec: string | undefined): void => {
    if (!spec || out.has(spec) || out.size >= 16) return
    const slash = spec.indexOf('/')
    const provider = slash < 0 ? spec : spec.slice(0, slash)
    const preset = presets[provider]
    if (!preset || (preset.keyEnv && !keyFor(provider, preset))) return
    const model = slash < 0 ? preset.defaultModel : spec.slice(slash + 1)
    if (!model) return
    out.set(`${provider}/${model}`, `${model} (${preset.label})`)
  }
  add(current)
  add(config.model)
  for (const spec of config.recentModels ?? []) add(spec)
  for (const [id, p] of Object.entries(presets)) if (p.defaultModel && p.keyEnv) add(`${id}/${p.defaultModel}`)
  return [...out].map(([id, name]) => ({ id, name }))
}

export function rememberModel(config: Config, spec: string): void {
  config.recentModels = [spec, ...(config.recentModels ?? []).filter((s) => s !== spec)].slice(0, 8)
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
    const apiKey = keyFor(provider, preset)
    if (preset.keyEnv && !apiKey) return { error: `No key for ${preset.label} yet. Run /model, or set ${preset.keyEnv}.` }
    return { provider, preset, model: name, apiKey }
  }
  if (spec) {
    const slash = spec.indexOf('/')
    return slash < 0 ? pick(spec) : pick(spec.slice(0, slash), spec.slice(slash + 1))
  }
  for (const [id, p] of Object.entries(presets)) {
    if (p.keyEnv && process.env[p.keyEnv] && p.defaultModel) return pick(id)
  }
  return { error: 'No model set up yet.' }
}

// Stable folder name for a project (memory, sessions, allowed rules)
export function projectKey(root: string): string {
  const base = path.basename(root).replace(/[^\w.-]/g, '_').slice(0, 40) || 'root'
  return `${base}-${crypto.createHash('sha256').update(root).digest('hex').slice(0, 10)}`
}
