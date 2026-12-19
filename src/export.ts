import { withoutPlanNote } from './agent.js'
import type { Message } from './providers/types.js'
import { toolByName } from './tools.js'

// The conversation as Markdown for /export: prompts, answers and one line per tool call
export function conversationMarkdown(messages: Message[], meta: { title: string; model: string; cwd: string; date: Date }): string {
  const out: string[] = [`# ${meta.title || 'OpenCognit conversation'}`, '', `${meta.date.toISOString().slice(0, 16).replace('T', ' ')} · ${meta.model} · ${meta.cwd}`]
  for (const m of messages) {
    if (m.role === 'user') {
      // notes the agent adds for itself ("(The user undid …)") start with a parenthesis
      const text = withoutPlanNote(m.content)
      out.push('', text.startsWith('(') ? `> ${text}` : `## You\n\n${text}${m.images?.length ? `\n\n(${m.images.length} image${m.images.length > 1 ? 's' : ''})` : ''}`)
    } else if (m.role === 'assistant') {
      const calls = m.toolCalls.map((c) => {
        const [verb, target] = toolByName(c.name)?.describe(c.input) ?? [c.name, '']
        return `- ${verb} \`${target.split('\n')[0].slice(0, 120)}\``
      })
      if (m.text.trim() || calls.length) out.push('', '## OpenCognit', '', ...(m.text.trim() ? [m.text.trim()] : []), ...(calls.length ? ['', ...calls] : []))
    } else {
      const failed = m.results.filter((r) => r.isError).length
      if (failed) out.push('', `_${failed} tool call${failed > 1 ? 's' : ''} failed or refused_`)
    }
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n') + '\n'
}
