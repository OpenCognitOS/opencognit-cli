import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configDir } from './config.js'

// Agent skills: folders with a SKILL.md (front matter: name, description). The agent only sees the
// descriptions and loads a skill when a task matches — so they cost almost no context until used.
// Same format and folders as Claude Code and other CLIs, so installed skills work here too.
export interface Skill {
  name: string
  description: string
  dir: string
  source: 'project' | 'user'
}

export function skillDirs(root: string): { dir: string; source: Skill['source'] }[] {
  const home = os.homedir()
  return [
    { dir: path.join(root, '.opencognit', 'skills'), source: 'project' },
    { dir: path.join(root, '.agents', 'skills'), source: 'project' },
    { dir: path.join(root, '.claude', 'skills'), source: 'project' },
    { dir: path.join(configDir(), 'skills'), source: 'user' },
    { dir: path.join(home, '.agents', 'skills'), source: 'user' },
    { dir: path.join(home, '.claude', 'skills'), source: 'user' },
  ]
}

// Minimal front matter: name and description, also folded (>) or literal (|) blocks
export function frontMatter(text: string): Record<string, string> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!m) return {}
  const out: Record<string, string> = {}
  const lines = m[1].split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z_-]+):\s*(.*)$/.exec(lines[i])
    if (!kv) continue
    let value = kv[2].trim()
    if (value === '>' || value === '|' || value === '>-' || value === '|-' || value === '') {
      const block: string[] = []
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) block.push(lines[++i].trim())
      value = block.join(value.startsWith('|') ? '\n' : ' ')
    }
    out[kv[1]] = value.replace(/^["']|["']$/g, '')
  }
  return out
}

export function findSkills(root: string): Skill[] {
  const seen = new Set<string>()
  const out: Skill[] = []
  for (const { dir, source } of skillDirs(root)) {
    let entries: fs.Dirent[] = []
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      if (!e.isDirectory() && !e.isSymbolicLink()) continue
      const folder = path.join(dir, e.name)
      let text: string
      try {
        text = fs.readFileSync(path.join(folder, 'SKILL.md'), 'utf8')
      } catch {
        continue
      }
      const fm = frontMatter(text)
      const name = (fm.name || e.name).trim()
      if (seen.has(name)) continue
      seen.add(name)
      out.push({ name, description: (fm.description || '').slice(0, 400), dir: folder, source })
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

// What the agent gets when it loads a skill: SKILL.md and the other files it can read
export function loadSkill(skill: Skill): string {
  const body = fs.readFileSync(path.join(skill.dir, 'SKILL.md'), 'utf8')
  const files: string[] = []
  const walk = (d: string, prefix = ''): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (files.length >= 60) return
      const rel = prefix ? `${prefix}/${e.name}` : e.name
      if (e.isDirectory()) walk(path.join(d, e.name), rel)
      else if (rel !== 'SKILL.md') files.push(rel)
    }
  }
  try {
    walk(skill.dir)
  } catch {
    // unreadable folder
  }
  return `Skill folder: ${skill.dir}\n\n${body}${files.length ? `\n\nOther files in the skill (read them with read_file when the skill says so):\n${files.map((f) => `- ${path.join(skill.dir, f)}`).join('\n')}` : ''}`
}
