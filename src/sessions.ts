import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { configDir, projectKey } from './config.js'
import type { Message } from './providers/types.js'

export interface Session {
  id: string
  started: string
  updated: string
  title: string
  model: string
  messages: Message[]
}

export interface SessionSummary {
  id: string
  updated: string
  title: string
  model: string
  turns: number
}

// Conversations per project, so /resume can pick one up again. Stored in the config folder.
export class Sessions {
  readonly dir: string
  constructor(readonly root: string) {
    this.dir = path.join(configDir(), 'projects', projectKey(root), 'sessions')
  }

  static newId(): string {
    return `${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}-${crypto.randomBytes(3).toString('hex')}`
  }

  save(s: Session): void {
    fs.mkdirSync(this.dir, { recursive: true })
    const file = path.join(this.dir, `${s.id}.json`)
    // cwd lets other tools (the OpenCognit app's history) show which project a session belongs to
    fs.writeFileSync(file + '.tmp', JSON.stringify({ ...s, cwd: this.root }))
    fs.renameSync(file + '.tmp', file)
  }

  load(id: string): Session | null {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.dir, `${id}.json`), 'utf8')) as Session
    } catch {
      return null
    }
  }

  list(limit = 30): SessionSummary[] {
    let files: string[] = []
    try {
      files = fs.readdirSync(this.dir).filter((f) => f.endsWith('.json'))
    } catch {
      return []
    }
    const out: SessionSummary[] = []
    for (const f of files) {
      const s = this.load(f.slice(0, -5))
      if (s) out.push({ id: s.id, updated: s.updated, title: s.title, model: s.model, turns: s.messages.filter((m) => m.role === 'user').length })
    }
    return out.sort((a, b) => b.updated.localeCompare(a.updated)).slice(0, limit)
  }
}

// Prompt history across sessions (↑ in the input), newest last
export class History {
  private file = path.join(configDir(), 'history.jsonl')
  entries: string[] = []
  constructor() {
    try {
      this.entries = fs
        .readFileSync(this.file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as string)
        .slice(-500)
    } catch {
      this.entries = []
    }
  }
  add(line: string): void {
    if (!line.trim() || this.entries.at(-1) === line) return
    this.entries.push(line)
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      fs.appendFileSync(this.file, JSON.stringify(line) + '\n')
    } catch {
      // history is a convenience
    }
  }
}
