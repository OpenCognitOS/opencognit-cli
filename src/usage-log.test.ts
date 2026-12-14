import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { logUsage, usageLogFile } from './usage-log'

const old = { ...process.env }
afterEach(() => {
  process.env = { ...old }
})

describe('usage log', () => {
  it('writes numbers only, cache split off, local models marked', () => {
    process.env.OPENCOGNIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-usage-'))
    delete process.env.OPENCOGNIT_MOCK
    logUsage({ cwd: '/p', provider: 'Anthropic', model: 'claude-opus-5-5', usage: { input: 1000, output: 50, cacheRead: 800 } })
    logUsage({ cwd: '/p', provider: 'Ollama', model: 'qwen3:8b', usage: { input: 10, output: 5 } })
    const lines = fs.readFileSync(usageLogFile(), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(lines[0]).toMatchObject({ cwd: '/p', model: 'claude-opus-5-5', input: 200, cacheRead: 800, output: 50 })
    expect(lines[1].model).toBe('qwen3:8b@local')
    expect(Object.keys(lines[0]).sort()).toEqual(['cacheRead', 'cwd', 'input', 'model', 'output', 'provider', 'ts'])
  })
})
