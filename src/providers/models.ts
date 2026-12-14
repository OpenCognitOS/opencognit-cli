import Anthropic from '@anthropic-ai/sdk'
import OpenAI from 'openai'
import type { ProviderPreset } from '../config.js'

export interface ModelEntry {
  id: string
  free?: boolean
  // context window in tokens, when the provider says
  context?: number
}

// Not chat models: embeddings, speech, images, moderation …
const NOT_CHAT = /embed|tts|audio|speech|whisper|transcri|image|imagen|dall-e|veo|moderation|realtime|rerank|guard|aqa|learnlm/i

// Ask the provider which models it offers, so the list is never out of date
export async function listModels(preset: ProviderPreset, apiKey?: string): Promise<ModelEntry[]> {
  if (preset.kind === 'anthropic') {
    const client = new Anthropic({ apiKey })
    const out: ModelEntry[] = []
    for await (const m of client.models.list({ limit: 100 })) out.push({ id: m.id })
    return out
  }
  const client = new OpenAI({ baseURL: preset.baseURL, apiKey: apiKey ?? 'none', timeout: 15_000, maxRetries: 1 })
  const out: ModelEntry[] = []
  for await (const m of client.models.list()) {
    const raw = m as unknown as { id: string; supported_parameters?: string[]; pricing?: { prompt?: string; completion?: string }; context_length?: number; context_window?: number }
    const id = raw.id.replace(/^models\//, '')
    if (NOT_CHAT.test(id)) continue
    // OpenRouter says which models can call tools; the agent needs that
    if (raw.supported_parameters && !raw.supported_parameters.includes('tools')) continue
    const free = id.endsWith(':free') || (raw.pricing ? Number(raw.pricing.prompt) === 0 && Number(raw.pricing.completion) === 0 : undefined)
    const context = Number(raw.context_length ?? raw.context_window) || undefined
    out.push({ id, free: free || undefined, context })
  }
  // free ones first, then by name
  return out.sort((a, b) => Number(!!b.free) - Number(!!a.free) || a.id.localeCompare(b.id))
}
