import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { COMMANDS, type CommandInfo } from './commands.js'
import { configDir } from './config.js'
import { frontMatter } from './skills.js'

// Your own slash commands: Markdown files whose text becomes the prompt. Same folders and format as
// Claude Code (.claude/commands), so existing ones work here too. "review/pr.md" becomes /review:pr.
// $ARGUMENTS stands for everything after the name, $1 … $9 for single words.
export interface CustomCommand extends CommandInfo {
  file: string
  body: string
  source: 'project' | 'user'
}

export function commandDirs(root: string): { dir: string; source: CustomCommand['source'] }[] {
  const home = os.homedir()
  return [
    { dir: path.join(root, '.opencognit', 'commands'), source: 'project' },
    { dir: path.join(root, '.claude', 'commands'), source: 'project' },
    { dir: path.join(configDir(), 'commands'), source: 'user' },
    { dir: path.join(home, '.claude', 'commands'), source: 'user' },
  ]
}

const stripFrontMatter = (text: string): string => text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim()

export function findCommands(root: string): CustomCommand[] {
  const builtIn = new Set(COMMANDS.map((c) => c.name))
  const seen = new Set<string>()
  const out: CustomCommand[] = []
  for (const { dir, source } of commandDirs(root)) {
    const walk = (folder: string, prefix: string[]): void => {
      let entries: fs.Dirent[]
      try {
        entries = fs.readdirSync(folder, { withFileTypes: true })
      } catch {
        return
      }
      for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        const full = path.join(folder, e.name)
        if (e.isDirectory() && prefix.length < 3) walk(full, [...prefix, e.name])
        else if (e.isFile() && e.name.endsWith('.md')) {
          const name = '/' + [...prefix, e.name.slice(0, -3)].join(':')
          // built-in commands win, then the first folder in the list
          if (builtIn.has(name) || seen.has(name) || !/^\/[\w:.-]+$/.test(name)) continue
          let text: string
          try {
            text = fs.readFileSync(full, 'utf8')
          } catch {
            continue
          }
          const meta = frontMatter(text)
          const body = stripFrontMatter(text)
          if (!body) continue
          seen.add(name)
          const first = body.split('\n').find((l) => l.trim())?.replace(/^#+\s*/, '') ?? ''
          out.push({
            name,
            args: meta['argument-hint'] || undefined,
            description: (meta.description || first).slice(0, 100) + (source === 'user' ? ' (user)' : ''),
            file: full,
            body,
            source,
          })
        }
      }
    }
    walk(dir, [])
  }
  return out
}

// The prompt a command turns into, with its arguments filled in
export function expandCommand(cmd: CustomCommand, args: string): string {
  const words = args.split(/\s+/).filter(Boolean)
  let used = false
  const text = cmd.body
    .replace(/\$ARGUMENTS/g, () => ((used = true), args))
    .replace(/\$([1-9])/g, (_, n: string) => ((used = true), words[Number(n) - 1] ?? ''))
  return !used && args ? `${text}\n\nArguments: ${args}` : text
}
