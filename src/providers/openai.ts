import OpenAI from 'openai'
import type { Message, Provider, SendOptions, ToolCall, Turn } from './types.js'

type ChatMessage = OpenAI.Chat.Completions.ChatCompletionMessageParam

function toOpenAI(system: string, messages: Message[]): ChatMessage[] {
  const out: ChatMessage[] = [{ role: 'system', content: system }]
  for (const m of messages) {
    if (m.role === 'user')
      out.push({
        role: 'user',
        content: m.images?.length
          ? [{ type: 'text', text: m.content }, ...m.images.map((img) => ({ type: 'image_url' as const, image_url: { url: `data:${img.mediaType};base64,${img.data}` } }))]
          : m.content,
      })
    else if (m.role === 'tool') for (const r of m.results) out.push({ role: 'tool', tool_call_id: r.id, content: r.content })
    else {
      out.push({
        role: 'assistant',
        content: m.text || null,
        ...(m.toolCalls.length
          ? { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: JSON.stringify(c.input) } })) }
          : {}),
      })
    }
  }
  return out
}

function parseArgs(text: string): Record<string, unknown> {
  try {
    const v = JSON.parse(text || '{}') as unknown
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
  } catch {
    return { _invalid: text }
  }
}

// Any server that speaks the OpenAI chat API: OpenAI, DeepSeek, OpenRouter, Mistral, Z.ai, Ollama …
export function openaiProvider(model: string, label: string, baseURL?: string, apiKey?: string): Provider {
  const client = new OpenAI({ baseURL, apiKey: apiKey ?? 'none' })
  return {
    label,
    model,
    async send({ system, messages, tools, signal, onText }: SendOptions): Promise<Turn> {
      const stream = await client.chat.completions.create(
        {
          model,
          stream: true,
          stream_options: { include_usage: true },
          messages: toOpenAI(system, messages),
          tools: tools.map((t) => ({ type: 'function' as const, function: { name: t.name, description: t.description, parameters: t.parameters } })),
        },
        { signal },
      )
      let text = ''
      let finish: string | null = null
      const usage: { input: number; output: number; cacheRead?: number } = { input: 0, output: 0 }
      const calls = new Map<number, { id: string; name: string; args: string }>()
      for await (const chunk of stream) {
        if (chunk.usage) {
          usage.input = chunk.usage.prompt_tokens
          usage.output = chunk.usage.completion_tokens
          usage.cacheRead = chunk.usage.prompt_tokens_details?.cached_tokens ?? 0
        }
        const choice = chunk.choices[0]
        if (!choice) continue
        if (choice.finish_reason) finish = choice.finish_reason
        const delta = choice.delta
        if (delta?.content) {
          text += delta.content
          onText(delta.content)
        }
        for (const tc of delta?.tool_calls ?? []) {
          const cur = calls.get(tc.index) ?? { id: '', name: '', args: '' }
          if (tc.id) cur.id = tc.id
          if (tc.function?.name) cur.name += tc.function.name
          if (tc.function?.arguments) cur.args += tc.function.arguments
          calls.set(tc.index, cur)
        }
      }
      const toolCalls: ToolCall[] = [...calls.entries()]
        .sort(([a], [b]) => a - b)
        .map(([i, c]) => ({ id: c.id || `call_${i}`, name: c.name, input: parseArgs(c.args) }))
      return { text, toolCalls, usage, stop: finish === 'length' ? 'length' : toolCalls.length ? 'tools' : 'end' }
    },
  }
}
