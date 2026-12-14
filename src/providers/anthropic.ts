import Anthropic from '@anthropic-ai/sdk'
import type { Message, Provider, SendOptions, ToolCall, Turn } from './types.js'

type Param = Anthropic.MessageParam

function toAnthropic(messages: Message[]): Param[] {
  return messages.map((m): Param => {
    if (m.role === 'user') return { role: 'user', content: m.content }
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

export function anthropicProvider(model: string, label: string, apiKey?: string): Provider {
  const client = new Anthropic({ apiKey })
  return {
    label,
    model,
    async send({ system, messages, tools, signal, onText }: SendOptions): Promise<Turn> {
      const stream = client.messages.stream(
        {
          model,
          max_tokens: 32000,
          system,
          thinking: { type: 'adaptive' },
          messages: toAnthropic(messages),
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
