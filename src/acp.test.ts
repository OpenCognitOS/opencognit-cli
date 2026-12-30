import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { runAcp } from './acp'
import { Agent } from './agent'
import { Memory } from './memory'
import { SettingsStore } from './settings'
import type { Provider, Turn } from './providers/types'
import { Sessions } from './sessions'

function scripted(turns: Partial<Turn>[]): Provider {
  let i = 0
  return {
    label: 'test',
    model: 'test-model',
    async send({ onText }) {
      const t = turns[i++] ?? { text: 'done' }
      if (t.text) onText(t.text)
      const toolCalls = (t.toolCalls ?? []).map((c, k) => ({ ...c, id: c.id || `c${i}_${k}` }))
      return { text: t.text ?? '', toolCalls, usage: { input: 10, output: 5 }, stop: toolCalls.length ? 'tools' : 'end' }
    },
  }
}

// A tiny ACP client: sends requests, collects everything the agent writes
function client(turns: Partial<Turn>[], answer: (params: Record<string, unknown>) => unknown) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-acp-'))
  process.env.OPENCOGNIT_HOME = path.join(dir, '.home')
  execFileSync('git', ['init', '-q'], { cwd: dir })
  fs.writeFileSync(path.join(dir, 'a.txt'), 'old\n')
  const input = new PassThrough()
  const output = new PassThrough()
  const seen: Record<string, unknown>[] = []
  const waiters = new Map<number, (m: Record<string, unknown>) => void>()
  let buf = ''
  output.on('data', (d: Buffer) => {
    buf += d.toString()
    let nl: number
    while ((nl = buf.indexOf('\n')) >= 0) {
      const msg = JSON.parse(buf.slice(0, nl)) as Record<string, unknown>
      buf = buf.slice(nl + 1)
      seen.push(msg)
      if (msg.method === 'session/request_permission') input.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: answer(msg.params as Record<string, unknown>) }) + '\n')
      else if (typeof msg.id === 'number' && waiters.has(msg.id)) waiters.get(msg.id)!(msg)
    }
  })
  const provider = scripted(turns)
  const done = runAcp({
    input,
    output,
    version: 'test',
    sessionsFor: (d) => new Sessions(d),
    createAgent: (d) => new Agent(provider, d, d, new Memory(d), {}, new SettingsStore(d)),
  })
  let id = 100
  const call = (method: string, params: object) =>
    new Promise<Record<string, unknown>>((resolve) => {
      const n = id++
      waiters.set(n, resolve)
      input.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n')
    })
  return { dir, call, seen, close: () => (input.end(), done) }
}

const updates = (seen: Record<string, unknown>[]) =>
  seen.filter((m) => m.method === 'session/update').map((m) => (m.params as { update: Record<string, unknown> }).update)

describe('ACP', () => {
  it('handshakes, streams text and ends the turn', async () => {
    const c = client([{ text: 'Hello from OpenCognit' }], () => ({}))
    const init = await c.call('initialize', { protocolVersion: 1, clientCapabilities: {} })
    expect((init.result as { agentCapabilities: { loadSession: boolean } }).agentCapabilities.loadSession).toBe(true)
    const s = await c.call('session/new', { cwd: c.dir, mcpServers: [] })
    const sessionId = (s.result as { sessionId: string }).sessionId
    const r = await c.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'hi' }] })
    expect(r.result).toEqual({ stopReason: 'end_turn' })
    expect(updates(c.seen).some((u) => u.sessionUpdate === 'agent_message_chunk' && (u.content as { text: string }).text === 'Hello from OpenCognit')).toBe(true)
    await c.close()
  })

  it('asks the client before an edit and sends the diff', async () => {
    const asked: Record<string, unknown>[] = []
    const c = client(
      [{ toolCalls: [{ id: 'e1', name: 'edit_file', input: { path: 'a.txt', old_text: 'old', new_text: 'new' } }] }, { text: 'ok' }],
      (p) => (asked.push(p), { outcome: { outcome: 'selected', optionId: 'allow_once' } }),
    )
    await c.call('initialize', { protocolVersion: 1 })
    const sessionId = ((await c.call('session/new', { cwd: c.dir })).result as { sessionId: string }).sessionId
    await c.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'change it' }] })
    expect((asked[0].toolCall as { kind: string }).kind).toBe('edit')
    expect(fs.readFileSync(path.join(c.dir, 'a.txt'), 'utf8')).toBe('new\n')
    const done = updates(c.seen).find((u) => u.sessionUpdate === 'tool_call_update' && u.status === 'completed')
    expect((done?.content as { type: string }[])[0].type).toBe('diff')
    await c.close()
  })

  it('a rejected command does not run, a blocked one is never asked', async () => {
    const asked: unknown[] = []
    const c = client(
      [
        { toolCalls: [{ id: 'b1', name: 'bash', input: { command: 'touch made-it' } }] },
        { toolCalls: [{ id: 'b2', name: 'bash', input: { command: 'git reset --hard' } }] },
        { text: 'ok' },
      ],
      (p) => (asked.push(p), { outcome: { outcome: 'selected', optionId: 'reject_once' } }),
    )
    await c.call('initialize', { protocolVersion: 1 })
    const sessionId = ((await c.call('session/new', { cwd: c.dir })).result as { sessionId: string }).sessionId
    await c.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'go' }] })
    expect(asked).toHaveLength(1)
    expect(fs.existsSync(path.join(c.dir, 'made-it'))).toBe(false)
    const failed = updates(c.seen).filter((u) => u.sessionUpdate === 'tool_call_update' && u.status === 'failed')
    expect(failed.map((u) => u.toolCallId)).toEqual(['b1', 'b2'])
    await c.close()
  })

  it('loads a saved session and plays it back', async () => {
    const c = client([{ text: 'first answer' }], () => ({}))
    await c.call('initialize', { protocolVersion: 1 })
    const sessionId = ((await c.call('session/new', { cwd: c.dir })).result as { sessionId: string }).sessionId
    await c.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'remember me' }] })
    await c.close()
    const d = client([{ text: 'second' }], () => ({}))
    process.env.OPENCOGNIT_HOME = path.join(c.dir, '.home')
    await d.call('initialize', { protocolVersion: 1 })
    await d.call('session/load', { sessionId, cwd: c.dir })
    const played = updates(d.seen).filter((u) => u.sessionUpdate === 'user_message_chunk')
    expect((played[0].content as { text: string }).text).toBe('remember me')
    await d.close()
  })
  it('offers the built-in commands and answers them without the model', async () => {
    const c = client([{ toolCalls: [{ id: 'w1', name: 'write_file', input: { path: 'b.txt', content: 'x\n' } }] }, { text: 'written' }], () => ({ outcome: { outcome: 'selected', optionId: 'allow_once' } }))
    await c.call('initialize', { protocolVersion: 1 })
    const sessionId = ((await c.call('session/new', { cwd: c.dir })).result as { sessionId: string }).sessionId
    const say = async (text: string): Promise<string> => {
      const from = c.seen.length
      const r = await c.call('session/prompt', { sessionId, prompt: [{ type: 'text', text }] })
      expect(r.result).toEqual({ stopReason: 'end_turn' })
      return updates(c.seen.slice(from)).filter((u) => u.sessionUpdate === 'agent_message_chunk').map((u) => (u.content as { text: string }).text).join('')
    }
    expect(await say('write it')).toBe('written')
    await new Promise((r) => setTimeout(r, 20))
    const offered = updates(c.seen).find((u) => u.sessionUpdate === 'available_commands_update')!.availableCommands as { name: string }[]
    expect(offered.map((x) => x.name)).toEqual(expect.arrayContaining(['review', 'commit', 'undo', 'compact']))
    expect(await say('/diff')).toContain('| `b.txt` | new |')
    expect(await say('/cost')).toContain('| Input | 20 |')
    expect(await say('/undo')).toContain('removed `b.txt`')
    expect(fs.existsSync(path.join(c.dir, 'b.txt'))).toBe(false)
    expect(await say('/undo')).toContain('Nothing to undo')
    expect(await say('/export ../out.md')).toContain('Only files inside the project')
    expect(await say('/export a.txt')).toContain('exists already')
    expect(fs.readFileSync(path.join(c.dir, 'a.txt'), 'utf8')).toBe('old\n')
    // these two are work for the model
    expect(await say('/review')).toBe('done')
    expect(await say('/compact')).toContain('Conversation compacted')
    await c.close()
  })

  it('offers the modes, plans in plan mode and sends the todo list as a plan update', async () => {
    const asked: Record<string, unknown>[] = []
    const c = client(
      [
        { toolCalls: [{ id: 't1', name: 'todo_write', input: { todos: [{ content: 'Change a.txt', status: 'pending' }] } }] },
        { toolCalls: [{ id: 'p1', name: 'exit_plan_mode', input: { plan: '1. Change a.txt' } }] },
        { toolCalls: [{ id: 'e1', name: 'edit_file', input: { path: 'a.txt', old_text: 'old', new_text: 'new' } }] },
        { text: 'done' },
      ],
      (p) => (asked.push(p), { outcome: { outcome: 'selected', optionId: 'allow_always' } }),
    )
    await c.call('initialize', { protocolVersion: 1 })
    const s = (await c.call('session/new', { cwd: c.dir })).result as { sessionId: string; modes: { currentModeId: string; availableModes: { id: string }[] } }
    expect(s.modes.availableModes.map((m) => m.id)).toEqual(['ask', 'edits', 'auto', 'plan'])
    await c.call('session/set_mode', { sessionId: s.sessionId, modeId: 'plan' })
    await c.call('session/prompt', { sessionId: s.sessionId, prompt: [{ type: 'text', text: 'change it' }] })
    const u = updates(c.seen)
    expect(u.find((x) => x.sessionUpdate === 'plan')?.entries).toEqual([{ content: 'Change a.txt', priority: 'medium', status: 'pending' }])
    expect((asked[0].toolCall as { title: string }).title).toBe('Plan ready')
    expect(u.some((x) => x.sessionUpdate === 'current_mode_update' && x.currentModeId === 'edits')).toBe(true)
    // edits allowed after the plan: no second question
    expect(asked).toHaveLength(1)
    expect(fs.readFileSync(path.join(c.dir, 'a.txt'), 'utf8')).toBe('new\n')
    await c.close()
  })
})
