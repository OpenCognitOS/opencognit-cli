import { describe, expect, it } from 'vitest'
import { PLAN_NOTE } from './agent'
import { conversationMarkdown } from './export'

describe('/export', () => {
  it('writes prompts, answers and tool calls as Markdown', () => {
    const md = conversationMarkdown(
      [
        { role: 'user', content: `${PLAN_NOTE}\n\nFix the form`, images: [{ mediaType: 'image/png', data: 'x' }] },
        { role: 'assistant', text: 'Looking.', toolCalls: [{ id: '1', name: 'read_file', input: { path: 'src/form.tsx' } }] },
        { role: 'tool', results: [{ id: '1', name: 'read_file', content: 'secret file body' }] },
        { role: 'assistant', text: 'Done.', toolCalls: [] },
      ],
      { title: 'Fix the form', model: 'm', cwd: '/p', date: new Date('2026-12-19T10:00:00Z') },
    )
    expect(md).toContain('# Fix the form')
    expect(md).toContain('## You\n\nFix the form\n\n(1 image)')
    expect(md).toContain('- Read `src/form.tsx`')
    expect(md).toContain('Done.')
    expect(md).not.toContain('Plan mode')
    expect(md).not.toContain('secret file body')
  })
})
