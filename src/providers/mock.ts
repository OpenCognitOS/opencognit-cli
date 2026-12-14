import fs from 'node:fs'
import type { Provider, Turn } from './types.js'

// Scripted provider for tests and demos: OPENCOGNIT_MOCK points to a JSON list of turns
// ({ text, toolCalls: [{ name, input }] }), answered one after another.
export function mockProvider(file: string): Provider {
  const script = JSON.parse(fs.readFileSync(file, 'utf8')) as { text?: string; toolCalls?: { name: string; input: Record<string, unknown> }[] }[]
  let step = 0
  return {
    // demos and screenshots can show a model name (OPENCOGNIT_MOCK_MODEL="deepseek-chat|DeepSeek API")
    label: process.env.OPENCOGNIT_MOCK_MODEL?.split('|')[1] ?? 'Test script',
    model: process.env.OPENCOGNIT_MOCK_MODEL?.split('|')[0] ?? 'mock',
    async send({ onText }): Promise<Turn> {
      const turn = script[step++] ?? { text: '(end of script)' }
      for (const word of (turn.text ?? '').split(/(?<= )/)) {
        onText(word)
        await new Promise((r) => setTimeout(r, 5))
      }
      const toolCalls = (turn.toolCalls ?? []).map((c, i) => ({ id: `mock_${step}_${i}`, name: c.name, input: c.input }))
      return { text: turn.text ?? '', toolCalls, usage: { input: 1000, output: 100 }, stop: toolCalls.length ? 'tools' : 'end' }
    },
  }
}
