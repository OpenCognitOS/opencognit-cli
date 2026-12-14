import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { keyFor, PRESETS, resolveModel, saveKey } from './config'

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

describe('saved keys', () => {
  it('are readable only by the user and lose to the environment', () => {
    process.env.OPENCOGNIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-keys-'))
    delete process.env.GEMINI_API_KEY
    saveKey('gemini', 'saved')
    expect(keyFor('gemini', PRESETS.gemini)).toBe('saved')
    if (process.platform !== 'win32') expect(fs.statSync(path.join(process.env.OPENCOGNIT_HOME, 'keys.json')).mode & 0o777).toBe(0o600)
    process.env.GEMINI_API_KEY = 'env'
    expect(keyFor('gemini', PRESETS.gemini)).toBe('env')
    const c = resolveModel({}, 'gemini/some-model')
    expect('error' in c ? c.error : c.apiKey).toBe('env')
  })
})
