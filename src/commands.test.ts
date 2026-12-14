import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { matchCommands } from './commands'
import { Memory } from './memory'
import { History, Sessions } from './sessions'

describe('slash menu', () => {
  it('opens on "/" with every command, narrows while typing', () => {
    expect(matchCommands('/').length).toBeGreaterThan(10)
    expect(matchCommands('/re').map((c) => c.name).slice(0, 2)).toEqual(['/resume', '/review'])
    expect(matchCommands('/undo x')).toEqual([])
    expect(matchCommands('hello')).toEqual([])
  })
  it('also finds commands by what they do', () => {
    expect(matchCommands('/secret').map((c) => c.name)).toContain('/commit')
  })
})

describe('memory, sessions, history', () => {
  const home = () => {
    process.env.OPENCOGNIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-s-'))
    return process.env.OPENCOGNIT_HOME
  }
  it('forgets a note by its number', () => {
    home()
    const m = new Memory('/p')
    m.add('one')
    m.add('two')
    m.add('three')
    expect(m.remove(2)).toBe('two')
    expect(m.notes().map((n) => n.text)).toEqual(['one', 'three'])
    expect(m.remove(9)).toBeNull()
  })
  it('lists sessions newest first', () => {
    home()
    const s = new Sessions('/p')
    s.save({ id: 'a', started: '2026-01-01', updated: '2026-01-01T10:00:00Z', title: 'old', model: 'm', messages: [{ role: 'user', content: 'x' }] })
    s.save({ id: 'b', started: '2026-01-02', updated: '2026-01-02T10:00:00Z', title: 'new', model: 'm', messages: [] })
    expect(s.list().map((x) => x.title)).toEqual(['new', 'old'])
    expect(s.load('a')?.messages).toHaveLength(1)
  })
  it('keeps prompt history across starts, without repeats', () => {
    home()
    const h = new History()
    h.add('fix it')
    h.add('fix it')
    h.add('/diff')
    expect(new History().entries).toEqual(['fix it', '/diff'])
  })
})
