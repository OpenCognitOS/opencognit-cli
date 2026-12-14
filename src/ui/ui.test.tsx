import { render } from 'ink-testing-library'
import { describe, expect, it } from 'vitest'
import { Approval } from './Approval'
import { Prompt } from './Prompt'
import { CompactHeader, StartBox, type StartInfo } from './StartBox'

const info: StartInfo = {
  version: '0.1.0',
  model: 'deepseek-chat',
  provider: 'DeepSeek API',
  error: null,
  folder: '~/code/shop',
  branch: 'main',
  notes: 3,
  lastNote: 'tests run with vitest',
  rules: 29,
  mode: 'asks before edits',
  compact: false,
}

const tick = () => new Promise((r) => setTimeout(r, 30))

describe('terminal UI', () => {
  it('start box shows model, memory and guardrails, and fits its width', () => {
    const frame = render(<StartBox info={info} width={90} />).lastFrame() ?? ''
    expect(frame).toContain('OpenCognit')
    expect(frame).toContain('deepseek-chat')
    expect(frame).toContain('3 notes')
    expect(frame).toContain('29 rules')
    for (const line of frame.split('\n')) expect([...line].length).toBeLessThanOrEqual(90)
  })

  it('compact header has three lines next to the logo', () => {
    const frame = render(<CompactHeader info={{ ...info, compact: true }} width={90} />).lastFrame() ?? ''
    expect(frame).toContain('OpenCognit 0.1.0')
    expect(frame).toContain('deepseek-chat · DeepSeek API · asks before edits')
    expect(frame).toContain('~/code/shop  main')
  })

  it('approval box lists the unpacked commands and the keys', () => {
    const frame =
      render(
        <Approval
          width={90}
          req={{
            id: 'c1',
            tool: 'bash',
            input: {},
            kind: 'guard',
            verb: 'Run',
            target: 'x',
            command: 'bash -c "npm test && git push"',
            rule: { id: 'approval-git-push', name: 'Push to remote', pattern: '', tier: 'approval', message: '' },
            unpacked: [
              { command: 'npm test', verdict: 'allowed' },
              { command: 'git push', verdict: 'approval', rule: 'Push to remote' },
            ],
          }}
        />,
      ).lastFrame() ?? ''
    expect(frame).toContain('Approval needed')
    expect(frame).toContain('needs approval')
    expect(frame).toContain('always in this project')
  })

  it('typing / opens the command menu, Enter runs the picked command', async () => {
    const submitted: string[] = []
    const ui = render(<Prompt width={90} active dim={false} history={[]} placeholder="Ask" onSubmit={(l) => submitted.push(l)} />)
    ui.stdin.write('/')
    await tick()
    expect(ui.lastFrame()).toContain('/help')
    ui.stdin.write('und')
    await tick()
    expect(ui.lastFrame()).toContain('/undo')
    ui.stdin.write('\r')
    await tick()
    expect(submitted).toEqual(['/undo'])
  })

  it('history: ↑ brings back the last prompt', async () => {
    const ui = render(<Prompt width={90} active dim={false} history={['first', 'second']} placeholder="Ask" onSubmit={() => {}} />)
    ui.stdin.write('\u001b[A')
    await tick()
    expect(ui.lastFrame()).toContain('second')
  })
})
