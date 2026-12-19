import { describe, expect, it } from 'vitest'
import { withCache } from './anthropic'

describe('prompt caching', () => {
  it('marks the system prompt and the last block of the conversation', () => {
    const r = withCache('sys', [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: [{ type: 'text', text: 'yo' }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'a' }, { type: 'tool_result', tool_use_id: 't2', content: 'b' }] },
    ])
    expect(r.system).toEqual([{ type: 'text', text: 'sys', cache_control: { type: 'ephemeral' } }])
    const last = r.messages[2]!.content as Array<Record<string, unknown>>
    expect(last[0]!.cache_control).toBeUndefined()
    expect(last[1]!.cache_control).toEqual({ type: 'ephemeral' })
    // earlier messages stay untouched
    expect(r.messages[0]).toEqual({ role: 'user', content: 'hi' })
  })

  it('turns a plain user string into a cached text block without touching the input', () => {
    const input = [{ role: 'user' as const, content: 'hello' }]
    const r = withCache('', input)
    expect(r.system).toEqual([])
    expect(r.messages[0]!.content).toEqual([{ type: 'text', text: 'hello', cache_control: { type: 'ephemeral' } }])
    expect(input[0]!.content).toBe('hello')
  })

  it('handles an empty conversation', () => {
    expect(withCache('s', []).messages).toEqual([])
  })
})
