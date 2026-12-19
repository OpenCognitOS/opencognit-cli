export interface ToolCall {
  id: string
  name: string
  input: Record<string, unknown>
}

export interface ToolResult {
  id: string
  name: string
  content: string
  isError?: boolean
}

// One conversation in a provider-neutral shape. `raw` keeps the provider's own assistant
// content (e.g. Anthropic thinking blocks) so it can be sent back unchanged.
// A picture in a user message, base64 without the data: prefix
export interface ImagePart {
  mediaType: string
  data: string
}

export type Message =
  | { role: 'user'; content: string; images?: ImagePart[] }
  | { role: 'assistant'; text: string; toolCalls: ToolCall[]; raw?: { provider: string; content: unknown } }
  | { role: 'tool'; results: ToolResult[] }

export interface ToolSpec {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export interface Usage {
  // all input tokens of the request, cached ones included
  input: number
  output: number
  // part of input read from the provider's cache, if it says so
  cacheRead?: number
}

export interface Turn {
  text: string
  toolCalls: ToolCall[]
  raw?: { provider: string; content: unknown }
  usage: Usage
  stop: 'end' | 'tools' | 'length' | 'refusal'
}

export interface SendOptions {
  system: string
  messages: Message[]
  tools: ToolSpec[]
  signal?: AbortSignal
  onText: (delta: string) => void
}

export interface Provider {
  label: string
  model: string
  send(options: SendOptions): Promise<Turn>
}
