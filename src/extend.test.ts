import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Agent, type AgentEvent, type Answer, type ApprovalRequest } from './agent'
import { contextBar, knownContextWindow } from './context'
import { McpHub, mcpToolName } from './mcp'
import { Memory } from './memory'
import type { Provider, ToolSpec, Turn } from './providers/types'
import { SettingsStore } from './settings'
import { findSkills, frontMatter, loadSkill } from './skills'

const ECHO = path.join(__dirname, '__fixtures__', 'echo-mcp.mjs')

let dir: string
let hubs: McpHub[] = []
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-ext-'))
  process.env.OPENCOGNIT_HOME = path.join(dir, '.home')
  execFileSync('git', ['init', '-q'], { cwd: dir })
})
afterEach(async () => {
  await Promise.all(hubs.map((h) => h.close()))
  hubs = []
})

function skill(name: string, description: string, where = '.opencognit/skills') {
  const d = path.join(dir, where, name)
  fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(d, 'SKILL.md'), `---\nname: ${name}\ndescription: >\n  ${description}\n---\n\n# ${name}\n\nDo it like this.\n`)
  fs.writeFileSync(path.join(d, 'template.txt'), 'x')
}

function scripted(turns: Partial<Turn>[], seen?: { tools: ToolSpec[][]; system: string[] }): Provider {
  let i = 0
  return {
    label: 'test',
    model: 'test',
    async send({ tools, system }) {
      seen?.tools.push(tools)
      seen?.system.push(system)
      const t = turns[i++] ?? { text: 'done' }
      const toolCalls = (t.toolCalls ?? []).map((c, k) => ({ ...c, id: c.id || `c${i}_${k}` }))
      return { text: t.text ?? '', toolCalls, usage: t.usage ?? { input: 10, output: 5 }, stop: toolCalls.length ? 'tools' : 'end' }
    },
  }
}

async function run(agent: Agent, answers: Answer[] = []) {
  const events: AgentEvent[] = []
  const asked: ApprovalRequest[] = []
  await agent.run('go', { onEvent: (e) => events.push(e), ask: async (r) => (asked.push(r), answers.shift() ?? 'no') })
  return { events, asked }
}

describe('skills', () => {
  it('reads folded descriptions and finds skills in project and user folders', () => {
    expect(frontMatter('---\nname: a\ndescription: >\n  one\n  two\n---\nbody')).toEqual({ name: 'a', description: 'one two' })
    skill('release', 'How we cut a release')
    skill('style', 'House style for components', '.claude/skills')
    const found = findSkills(dir).filter((s) => s.source === 'project')
    expect(found.map((s) => s.name)).toEqual(['release', 'style'])
    expect(loadSkill(found[0])).toContain('template.txt')
  })

  it('lists skills in the system prompt and loads one with use_skill', async () => {
    skill('release', 'How we cut a release')
    const seen = { tools: [] as ToolSpec[][], system: [] as string[] }
    const a = new Agent(scripted([{ toolCalls: [{ id: '', name: 'use_skill', input: { name: 'release' } }] }, { text: 'ok' }], seen), dir, dir, new Memory(dir), {}, new SettingsStore(dir))
    await run(a)
    expect(seen.system[0]).toContain('- release: How we cut a release')
    expect(seen.tools[0].map((t) => t.name)).toContain('use_skill')
    const tool = a.messages.find((m) => m.role === 'tool')
    expect(tool?.role === 'tool' && tool.results[0].content).toContain('Do it like this.')
  })
})

describe('MCP', () => {
  it('connects to a stdio server, offers its tools and calls them after approval', async () => {
    const hub = new McpHub(dir, 'test')
    hubs.push(hub)
    await hub.start({ echo: { config: { command: process.execPath, args: [ECHO] }, source: 'test' } })
    expect(hub.servers.get('echo')?.status).toBe('ready')
    const name = mcpToolName('echo', 'echo')
    const seen = { tools: [] as ToolSpec[][], system: [] as string[] }
    const a = new Agent(scripted([{ toolCalls: [{ id: '', name, input: { text: 'hi' } }] }, { text: 'ok' }], seen), dir, dir, new Memory(dir), {}, new SettingsStore(dir))
    a.mcp = hub
    const r = await run(a, ['always'])
    expect(seen.tools[0].map((t) => t.name)).toContain(name)
    expect(r.asked[0].kind).toBe('mcp')
    const tool = a.messages.find((m) => m.role === 'tool')
    expect(tool?.role === 'tool' && tool.results[0].content).toBe('echo: hi')
    expect(new SettingsStore(dir).get().allow).toContain(name)
  })

  it('switches a server off and on again', async () => {
    const hub = new McpHub(dir, 'test')
    hubs.push(hub)
    await hub.start({ echo: { config: { command: process.execPath, args: [ECHO] }, source: 'test' } })
    await hub.setEnabled('echo', false)
    expect(hub.servers.get('echo')?.status).toBe('off')
    expect(hub.tools()).toEqual([])
    await hub.setEnabled('echo', true)
    expect(hub.servers.get('echo')?.status).toBe('ready')
    expect(hub.tools()).toHaveLength(1)
  })

  it('reports a server that does not start instead of failing', async () => {
    const hub = new McpHub(dir, 'test')
    hubs.push(hub)
    await hub.start({ broken: { config: { command: 'definitely-not-a-command-xyz' }, source: 'test' } })
    expect(hub.servers.get('broken')?.status).toBe('failed')
    expect(hub.tools()).toEqual([])
  })
})

describe('context', () => {
  it('knows common windows and draws the bar', () => {
    expect(knownContextWindow('claude-opus-5-5')).toBe(1_000_000)
    expect(knownContextWindow('deepseek-chat')).toBe(128_000)
    expect(knownContextWindow('something-else')).toBeNull()
    expect(contextBar(50, 100)).toEqual({ filled: '████', empty: '░░░░', percent: 50 })
  })

  it('summarizes first when the context is nearly full', async () => {
    const a = new Agent(
      scripted([{ text: 'first', usage: { input: 900, output: 50 } }, { text: 'Summary: we did things.' }, { text: 'second' }]),
      dir,
      dir,
      new Memory(dir),
      {},
      new SettingsStore(dir),
    )
    a.contextWindow = 1000
    await run(a)
    a.messages.push({ role: 'user', content: 'more' }, { role: 'assistant', text: 'ok', toolCalls: [] })
    const r = await run(a)
    expect(r.events.some((e) => e.type === 'notice' && e.text.includes('summarizing'))).toBe(true)
    expect(a.messages[0].role === 'user' && a.messages[0].content).toContain('Summary: we did things.')
  })
})
