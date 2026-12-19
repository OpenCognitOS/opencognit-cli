import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { Agent } from './agent'
import { Memory } from './memory'
import { printRun } from './print'
import { SettingsStore } from './settings'
import type { Provider } from './providers/types'

function agentWith(text: string): { agent: Agent; seen: () => unknown[] } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-print-'))
  process.env.OPENCOGNIT_HOME = path.join(dir, '.home')
  fs.writeFileSync(path.join(dir, 'pic.png'), 'png')
  const sent: unknown[] = []
  const provider: Provider = {
    label: 'test',
    model: 'test-model',
    async send({ messages, onText }) {
      sent.push(messages.at(-1))
      onText(text)
      return { text, toolCalls: [], usage: { input: 10, output: 5 }, stop: 'end' }
    },
  }
  return { agent: new Agent(provider, dir, dir, new Memory(dir), {}, new SettingsStore(dir)), seen: () => sent }
}

const collect = () => {
  const out: string[] = []
  return { out, write: (t: string) => void out.push(t) }
}

describe('print mode', () => {
  it('json prints one result object', async () => {
    const { agent } = agentWith('All good')
    const o = collect()
    const code = await printRun(agent, 'check', { format: 'json', yes: false, out: o.write, err: () => {} })
    expect(code).toBe(0)
    const result = JSON.parse(o.out.join(''))
    expect(result).toMatchObject({ type: 'result', is_error: false, result: 'All good', usage: { input_tokens: 10, output_tokens: 5 }, model: 'test-model' })
  })

  it('stream-json prints events as lines and ends with the result', async () => {
    const { agent } = agentWith('Hi')
    const o = collect()
    await printRun(agent, 'hi', { format: 'stream-json', yes: false, out: o.write, err: () => {} })
    const lines = o.out.join('').trim().split('\n').map((l) => JSON.parse(l))
    expect(lines[0]).toEqual({ type: 'text', delta: 'Hi' })
    expect(lines.at(-1).type).toBe('result')
  })

  it('attaches mentioned images to the prompt', async () => {
    const { agent, seen } = agentWith('a picture')
    await printRun(agent, 'what is @pic.png', { format: 'text', yes: false, out: () => {}, err: () => {} })
    expect(seen()[0]).toMatchObject({ role: 'user', images: [{ mediaType: 'image/png' }] })
  })
})
