import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { beforeEach, describe, expect, it } from 'vitest'

// The built CLI as users run it. Build first: npm run build
const CLI = path.resolve(__dirname, '../../dist/cli.js')

let dir: string
let home: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-e2e-'))
  home = path.join(dir, '.oc-home')
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'ignore' })
  git('init', '-q')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test')
  fs.writeFileSync(path.join(dir, 'app.js'), 'export const add = (a, b) => a - b\n')
  git('add', '-A')
  git('commit', '-qm', 'init')
})

function script(turns: unknown[]): string {
  const file = path.join(dir, '.script.json')
  fs.writeFileSync(file, JSON.stringify(turns))
  return file
}

function run(args: string[], turns: unknown[]) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, OPENCOGNIT_HOME: home, OPENCOGNIT_MOCK: script(turns) },
    timeout: 20_000,
  })
  return { code: r.status, out: r.stdout, err: r.stderr }
}

describe('opencognit (built)', () => {
  it('prints version and help', () => {
    expect(run(['--version'], []).out.trim()).toMatch(/^\d+\.\d+\.\d+$/)
    expect(run(['--help'], []).out).toContain('--acp')
  })

  it('-p --yes edits a file and prints the answer', () => {
    const r = run(['-p', 'fix add', '--yes'], [
      { toolCalls: [{ name: 'edit_file', input: { path: 'app.js', old_text: 'a - b', new_text: 'a + b' } }] },
      { text: 'Fixed: add now adds.' },
    ])
    expect(r.code).toBe(0)
    expect(r.out).toContain('Fixed: add now adds.')
    expect(fs.readFileSync(path.join(dir, 'app.js'), 'utf8')).toContain('a + b')
  })

  it('-p without --yes refuses edits, guardrails refuse a push even with --yes', () => {
    const noYes = run(['-p', 'fix add'], [
      { toolCalls: [{ name: 'edit_file', input: { path: 'app.js', old_text: 'a - b', new_text: 'a + b' } }] },
      { text: 'ok' },
    ])
    expect(fs.readFileSync(path.join(dir, 'app.js'), 'utf8')).toContain('a - b')
    expect(noYes.err).toContain('You said no')
    const push = run(['-p', 'push', '--yes'], [{ toolCalls: [{ name: 'bash', input: { command: 'git push origin main' } }] }, { text: 'ok' }])
    expect(push.err).toContain('You said no')
  })

  it('plan mode with --yes still changes nothing, json prints one result', () => {
    const edit = { name: 'edit_file', input: { path: 'app.js', old_text: 'a - b', new_text: 'a + b' } }
    const r = run(['-p', '--yes', '--permission-mode', 'plan', '--output-format', 'json', 'fix @app.js'], [{ toolCalls: [edit] }, { text: 'Plan: use a + b.' }])
    expect(r.code).toBe(0)
    expect(fs.readFileSync(path.join(dir, 'app.js'), 'utf8')).toContain('a - b')
    expect(JSON.parse(r.out)).toMatchObject({ type: 'result', is_error: false, result: 'Plan: use a + b.' })
  })

  it('refuses an unknown output format', () => {
    const r = run(['-p', '--output-format', 'xml', 'hi'], [])
    expect(r.code).toBe(2)
    expect(r.err).toContain('text, json, stream-json')
  })

  it('blocks a destructive command and keeps the history', () => {
    const r = run(['-p', 'reset', '--yes'], [{ toolCalls: [{ name: 'bash', input: { command: 'git reset --hard HEAD~1' } }] }, { text: 'ok' }])
    expect(r.err).toContain('Destroy git history')
    expect(execFileSync('git', ['rev-list', '--count', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()).toBe('1')
  })

  it('speaks ACP over stdio', async () => {
    const child = spawn(process.execPath, [CLI, '--acp'], {
      cwd: dir,
      env: { ...process.env, OPENCOGNIT_HOME: home, OPENCOGNIT_MOCK: script([{ text: 'hello over ACP' }]) },
    })
    const lines = readline.createInterface({ input: child.stdout })
    const replies = new Map<number, Record<string, unknown>>()
    const updates: Record<string, unknown>[] = []
    const waiters = new Map<number, () => void>()
    lines.on('line', (l) => {
      const m = JSON.parse(l) as Record<string, unknown>
      if (m.method === 'session/update') updates.push((m.params as { update: Record<string, unknown> }).update)
      if (typeof m.id === 'number') {
        replies.set(m.id, m)
        waiters.get(m.id)?.()
      }
    })
    const call = (id: number, method: string, params: object) =>
      new Promise<Record<string, unknown>>((resolve) => {
        waiters.set(id, () => resolve(replies.get(id)!))
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
      })
    await call(1, 'initialize', { protocolVersion: 1 })
    const s = await call(2, 'session/new', { cwd: dir, mcpServers: [] })
    const sessionId = (s.result as { sessionId: string }).sessionId
    const p = await call(3, 'session/prompt', { sessionId, prompt: [{ type: 'text', text: 'hi' }] })
    child.kill()
    expect(p.result).toEqual({ stopReason: 'end_turn' })
    const text = updates.filter((u) => u.sessionUpdate === 'agent_message_chunk').map((u) => (u.content as { text: string }).text).join('')
    expect(text).toBe('hello over ACP')
  })
})
