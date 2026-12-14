import { afterEach, describe, expect, it } from 'vitest'
import { resolveModel } from './config'

const saved = { ...process.env }
afterEach(() => {
  process.env = { ...saved }
})

describe('resolveModel', () => {
  it('uses provider defaults and the key from the environment', () => {
    process.env.DEEPSEEK_API_KEY = 'k'
    const c = resolveModel({}, 'deepseek')
    expect('error' in c ? c.error : c.model).toBe('deepseek-chat')
  })
  it('explains a missing key', () => {
    delete process.env.ANTHROPIC_API_KEY
    const c = resolveModel({}, 'anthropic/claude-opus-5-5')
    expect('error' in c && c.error).toContain('ANTHROPIC_API_KEY')
  })
  it('needs no key for ollama but a model name', () => {
    expect('error' in resolveModel({}, 'ollama')).toBe(true)
    const c = resolveModel({}, 'ollama/qwen3-coder')
    expect('error' in c ? c.error : c.model).toBe('qwen3-coder')
  })
})
