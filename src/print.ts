import type { Agent, AgentEvent, Answer } from './agent.js'
import { expandMentions } from './mentions.js'

export type OutputFormat = 'text' | 'json' | 'stream-json'
export const OUTPUT_FORMATS: OutputFormat[] = ['text', 'json', 'stream-json']

export interface PrintOptions {
  format: OutputFormat
  // allow edits and commands (guardrail matches are still refused: nobody can answer)
  yes: boolean
  out: (text: string) => void
  err: (text: string) => void
}

// One task without the interface (-p). text: the answer on stdout, notices on stderr.
// json: one object at the end. stream-json: every event as one JSON line, then the result.
export async function printRun(agent: Agent, prompt: string, o: PrintOptions): Promise<number> {
  const extra = expandMentions(prompt, agent.cwd)
  for (const s of extra.skipped) o.err(`Not attached: ${s}\n`)
  const before = { ...agent.usage }
  let failed = ''
  let answer = ''
  const line = (obj: object): void => o.out(JSON.stringify(obj) + '\n')
  const onEvent = (e: AgentEvent): void => {
    if (e.type === 'text') answer += e.delta
    else if (e.type === 'text-end') answer += '\n'
    if (e.type === 'notice' && e.tone === 'error') failed = e.text
    if (o.format === 'stream-json') return line(e)
    if (o.format === 'json') return
    if (e.type === 'text') o.out(e.delta)
    else if (e.type === 'text-end') o.out('\n')
    else if (e.type === 'blocked') o.err(`✕ ${e.verb} ${e.target}: ${e.reason}\n`)
    else if (e.type === 'notice') o.err(`${e.text}\n`)
  }
  const ask = async (req: Parameters<Parameters<Agent['run']>[1]['ask']>[0]): Promise<Answer> => (o.yes && req.kind !== 'guard' ? 'once' : 'no')
  const started = Date.now()
  await agent.run(extra.text, { onEvent, ask }, extra.images)
  if (o.format !== 'text') {
    // the last answer of the run, without the text between tool calls
    const last = agent.messages.findLast((m) => m.role === 'assistant')
    line({
      type: 'result',
      is_error: Boolean(failed),
      ...(failed ? { error: failed } : {}),
      result: last?.role === 'assistant' ? last.text : answer.trim(),
      duration_ms: Date.now() - started,
      usage: { input_tokens: agent.usage.input - before.input, output_tokens: agent.usage.output - before.output },
      model: agent.provider.model,
    })
  }
  return failed ? 1 : 0
}
