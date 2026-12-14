import type { ModelChoice } from '../config.js'
import { anthropicProvider } from './anthropic.js'
import { mockProvider } from './mock.js'
import { openaiProvider } from './openai.js'
import type { Provider } from './types.js'

export function createProvider(choice: ModelChoice): Provider {
  if (process.env.OPENCOGNIT_MOCK) return mockProvider(process.env.OPENCOGNIT_MOCK)
  if (choice.preset.kind === 'anthropic') return anthropicProvider(choice.model, choice.preset.label, choice.apiKey)
  return openaiProvider(choice.model, choice.preset.label, choice.preset.baseURL, choice.apiKey)
}
