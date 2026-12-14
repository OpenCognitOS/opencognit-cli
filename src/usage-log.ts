import fs from 'node:fs'
import path from 'node:path'
import { configDir } from './config.js'
import type { Usage } from './providers/types.js'

// Local token log, one JSON line per model answer: numbers only, never prompts or code.
// The OpenCognit app reads it for its usage dashboard, as it does with the logs of other CLIs.
// Turn it off with OPENCOGNIT_NO_USAGE_LOG=1.
export function usageLogFile(): string {
  return path.join(configDir(), 'usage.jsonl')
}

export function logUsage(entry: { cwd: string; provider: string; model: string; usage: Usage }): void {
  if (process.env.OPENCOGNIT_NO_USAGE_LOG === '1' || process.env.OPENCOGNIT_MOCK) return
  const cacheRead = Math.min(entry.usage.cacheRead ?? 0, entry.usage.input)
  const line = {
    ts: new Date().toISOString(),
    cwd: entry.cwd,
    provider: entry.provider,
    // local servers cost nothing; the app counts models ending in @local as free
    model: /^(Ollama|LM Studio|llama\.cpp)/.test(entry.provider) ? `${entry.model}@local` : entry.model,
    input: entry.usage.input - cacheRead,
    cacheRead,
    output: entry.usage.output,
  }
  try {
    fs.mkdirSync(configDir(), { recursive: true })
    fs.appendFileSync(usageLogFile(), JSON.stringify(line) + '\n', { mode: 0o600 })
  } catch {
    // a missing log must never stop the agent
  }
}
