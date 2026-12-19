import Anthropic from '@anthropic-ai/sdk'
import type { Message, Provider, SendOptions, ToolCall, Turn } from './types.js'

type Param = Anthropic.MessageParam

function toAnthropic(messages: Message[]): Param[] {
  return messages.map((m): Param => {
    if (m.role === 'user') {
      if (!m.images?.length) return { role: 'user', content: m.content }
      const images = m.images.map(
        (img): Anthropic.ImageBlockParam => ({ type: 'image', source: { type: 'base64', media_type: img.mediaType as Anthropic.Base64ImageSource['media_type'], data: img.data } }),
      )
      return { role: 'user', content: [...images, { type: 'text', text: m.content }] }
    }
    if (m.role === 'tool') {
      return {
        role: 'user',
        content: m.results.map((r) => ({ type: 'tool_result' as const, tool_use_id: r.id, content: r.content, is_error: r.isError })),
      }
    }
    // Send our own earlier content back unchanged (thinking blocks must stay as they were)
    if (m.raw?.provider === 'anthropic') return { role: 'assistant', content: m.raw.content as Param['content'] }
    const content: Anthropic.ContentBlockParam[] = []
    if (m.text) content.push({ type: 'text', text: m.text })
    for (const c of m.toolCalls) content.push({ type: 'tool_use', id: c.id, name: c.name, input: c.input })
    return { role: 'assistant', content }
  })
}

const CACHE: Anthropic.CacheControlEphemeral = { type: 'ephemeral' }

// Prompt caching: one breakpoint after tools + system (stable for the whole session),
// one on the last block of the conversation, so every turn reads the prefix the
// previous turn wrote. The API allows 4 breakpoints; we use 2.
export function withCache(system: string, messages: Param[]): { system: Anthropic.TextBlockParam[]; messages: Param[] } {
  const out = messages.slice()
  const last = out[out.length - 1]
  if (last) {
    const blocks: Anthropic.ContentBlockParam[] =
      typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : last.content.slice()
    const i = blocks.length - 1
    const b = blocks[i]
    // thinking blocks cannot carry cache_control; they are never last in a user turn anyway
    if (b && b.type !== 'thinking' && b.type !== 'redacted_thinking') {
      blocks[i] = { ...b, cache_control: CACHE } as Anthropic.ContentBlockParam
      out[out.length - 1] = { ...last, content: blocks } as Param
    }
  }
  return { system: system ? [{ type: 'text', text: system, cache_control: CACHE }] : [], messages: out }
}

export function anthropicProvider(model: string, label: string, apiKey?: string): Provider {
  const client = new Anthropic({ apiKey })
  return {
    label,
    model,
    async send({ system, messages, tools, signal, onText }: SendOptions): Promise<Turn> {
      const cached = withCache(system, toAnthropic(messages))
      const stream = client.messages.stream(
        {
          model,
          max_tokens: 32000,
          system: cached.system,
          thinking: { type: 'adaptive' },
          messages: cached.messages,
          tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters as Anthropic.Tool.InputSchema })),
        },
        { signal },
      )
      stream.on('text', (delta) => onText(delta))
      const final = await stream.finalMessage()
      let text = ''
      const toolCalls: ToolCall[] = []
      for (const block of final.content) {
        if (block.type === 'text') text += block.text
        else if (block.type === 'tool_use') toolCalls.push({ id: block.id, name: block.name, input: (block.input ?? {}) as Record<string, unknown> })
      }
      const reason = final.stop_reason as string | null
      return {
        text,
        toolCalls,
        raw: { provider: 'anthropic', content: final.content },
        usage: { input: final.usage.input_tokens + (final.usage.cache_read_input_tokens ?? 0) + (final.usage.cache_creation_input_tokens ?? 0), output: final.usage.output_tokens, cacheRead: final.usage.cache_read_input_tokens ?? 0 },
        stop: reason === 'refusal' ? 'refusal' : reason === 'max_tokens' ? 'length' : toolCalls.length ? 'tools' : 'end',
      }
    },
  }
}
