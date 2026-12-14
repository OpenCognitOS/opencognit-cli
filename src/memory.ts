import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { configDir, projectKey } from './config.js'

// The project root: the git top level, or the folder opencognit was started in
export function projectRoot(cwd: string): string {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || cwd
  } catch {
    return cwd
  }
}

export function gitBranch(cwd: string): string | null {
  try {
    return execFileSync('git', ['branch', '--show-current'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null
  } catch {
    return null
  }
}

export interface Note {
  date: string
  text: string
}

// Project memory: one Markdown file per project in the config folder, never in the repo.
// Each note is a line "- 2026-12-14 text".
export class Memory {
  readonly file: string
  constructor(root: string) {
    this.file = path.join(configDir(), 'projects', projectKey(root), 'memory.md')
  }

  notes(): Note[] {
    let text = ''
    try {
      text = fs.readFileSync(this.file, 'utf8')
    } catch {
      return []
    }
    return text
      .split('\n')
      .map((l) => /^- (\d{4}-\d{2}-\d{2}) (.+)$/.exec(l.trim()))
      .filter((m): m is RegExpExecArray => !!m)
      .map((m) => ({ date: m[1], text: m[2] }))
  }

  add(text: string, now = new Date()): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    if (!fs.existsSync(this.file)) fs.writeFileSync(this.file, '# Project memory\n\n')
    fs.appendFileSync(this.file, `- ${now.toISOString().slice(0, 10)} ${text}\n`)
  }

  // Remove note number n (1-based, as /memory lists them); returns the removed text
  remove(n: number): string | null {
    let lines: string[]
    try {
      lines = fs.readFileSync(this.file, 'utf8').split('\n')
    } catch {
      return null
    }
    let k = 0
    for (let i = 0; i < lines.length; i++) {
      const m = /^- (\d{4}-\d{2}-\d{2}) (.+)$/.exec(lines[i].trim())
      if (m && ++k === n) {
        lines.splice(i, 1)
        fs.writeFileSync(this.file, lines.join('\n'))
        return m[2]
      }
    }
    return null
  }
}
