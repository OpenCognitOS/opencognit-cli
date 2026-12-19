import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { withoutSecretEnv } from './guard/secret-guard.js'
import type { ToolSpec } from './providers/types.js'
import { fetchPage, parseUrl } from './web.js'

export type ToolKind = 'read' | 'edit' | 'bash' | 'memory' | 'todo' | 'plan' | 'web'

export type TodoStatus = 'pending' | 'in_progress' | 'completed'
export interface Todo {
  content: string
  status: TodoStatus
}
const TODO_STATUS: TodoStatus[] = ['pending', 'in_progress', 'completed']

// Check the list the model sent: every item needs text and a known status, at most one in progress
export function parseTodos(value: unknown): Todo[] | string {
  if (!Array.isArray(value)) return 'todos must be a list.'
  const out: Todo[] = []
  for (const item of value) {
    const o = (item ?? {}) as Record<string, unknown>
    const content = str(o.content).replace(/\s+/g, ' ').trim()
    const status = str(o.status) as TodoStatus
    if (!content) return 'Every todo needs content.'
    if (!TODO_STATUS.includes(status)) return `Unknown status “${status}”: use pending, in_progress or completed.`
    out.push({ content, status })
  }
  if (out.filter((t) => t.status === 'in_progress').length > 1) return 'Only one todo can be in_progress at a time.'
  return out
}

export interface DiffLine {
  n: number
  sign: ' ' | '+' | '-'
  text: string
}

export interface ToolOutcome {
  content: string
  isError?: boolean
  // one short line for the transcript, e.g. "+18 −2" or "✓ exit 0"
  note?: string
  diff?: DiffLine[]
}

export interface ToolContext {
  cwd: string
  signal?: AbortSignal
  remember: (note: string) => void
  setTodos?: (todos: Todo[]) => void
}

export interface Tool {
  spec: ToolSpec
  kind: ToolKind
  // verb and target as the transcript shows them: ["Edit", "src/form.tsx"]
  describe(input: Record<string, unknown>): [string, string]
  run(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome>
}

const MAX_OUTPUT = 30_000
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', 'target', '.venv', 'venv', '__pycache__', 'coverage'])

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v))
const resolve = (cwd: string, p: unknown): string => path.resolve(cwd, str(p))
export const rel = (cwd: string, p: string): string => {
  const r = path.relative(cwd, p)
  return r && !r.startsWith('..') && !path.isAbsolute(r) ? r : p
}

// Keep the start and the end of long output, the middle is rarely what matters
export function clip(text: string, max = MAX_OUTPUT): string {
  if (text.length <= max) return text
  const half = Math.floor(max / 2)
  return `${text.slice(0, half)}\n… ${text.length - max} characters left out …\n${text.slice(-half)}`
}

export function walk(root: string, limit: number): string[] {
  const out: string[] = []
  const stack = [root]
  while (stack.length && out.length < limit) {
    const dir = stack.pop()!
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) stack.push(path.join(dir, e.name))
      } else if (e.isFile()) {
        out.push(path.join(dir, e.name))
        if (out.length >= limit) break
      }
    }
  }
  return out
}

export function globToRegExp(glob: string): RegExp {
  let re = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === '*' && glob[i + 1] === '*') {
      re += glob[i + 2] === '/' ? '(?:.*/)?' : '.*'
      i += glob[i + 2] === '/' ? 2 : 1
    } else if (c === '*') re += '[^/]*'
    else if (c === '?') re += '[^/]'
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${re}$`)
}

// Line diff of one replacement, with line numbers from the file. Lines that old and new
// share at the start or end are shown as context, not as removed and added again.
export function editDiff(before: string, at: number, oldText: string, newText: string): DiffLine[] {
  const first = before.slice(0, at).split('\n').length
  const a = oldText.split('\n')
  const b = newText.split('\n')
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const lines: DiffLine[] = []
  if (first > 1 && head === 0) lines.push({ n: first - 1, sign: ' ', text: before.split('\n')[first - 2] })
  for (let i = 0; i < head; i++) lines.push({ n: first + i, sign: ' ', text: a[i] })
  a.slice(head, a.length - tail).forEach((t, i) => lines.push({ n: first + head + i, sign: '-', text: t }))
  b.slice(head, b.length - tail).forEach((t, i) => lines.push({ n: first + head + i, sign: '+', text: t }))
  b.slice(b.length - tail).forEach((t, i) => lines.push({ n: first + b.length - tail + i, sign: ' ', text: t }))
  return lines
}

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

const count = (diff: DiffLine[], sign: '+' | '-'): number => diff.filter((d) => d.sign === sign).length

export const TOOLS: Tool[] = [
  {
    kind: 'read',
    spec: {
      name: 'read_file',
      description: 'Read a text file. Lines are numbered. Use offset and limit for large files.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, offset: { type: 'number', description: 'first line, from 1' }, limit: { type: 'number' } },
        required: ['path'],
      },
    },
    describe: (i) => ['Read', str(i.path)],
    async run(i, ctx) {
      const file = resolve(ctx.cwd, i.path)
      const lines = fs.readFileSync(file, 'utf8').split('\n')
      const from = Math.max(1, Number(i.offset) || 1)
      const to = Math.min(lines.length, from - 1 + (Number(i.limit) || 2000))
      const body = lines.slice(from - 1, to).map((l, k) => `${String(from + k).padStart(5)}  ${l}`).join('\n')
      return { content: clip(body + (to < lines.length ? `\n… ${lines.length - to} more lines` : '')), note: plural(to - from + 1, 'line') }
    },
  },
  {
    kind: 'edit',
    spec: {
      name: 'edit_file',
      description: 'Replace one exact, unique piece of text in a file. Include enough surrounding lines to make old_text unique.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } },
        required: ['path', 'old_text', 'new_text'],
      },
    },
    describe: (i) => ['Edit', str(i.path)],
    async run(i, ctx) {
      const file = resolve(ctx.cwd, i.path)
      const before = fs.readFileSync(file, 'utf8')
      const oldText = str(i.old_text)
      const at = before.indexOf(oldText)
      if (!oldText || at < 0) return { content: 'old_text was not found in the file. Read the file again and copy the text exactly.', isError: true }
      if (before.indexOf(oldText, at + 1) >= 0) return { content: 'old_text occurs more than once. Add surrounding lines so it is unique.', isError: true }
      const newText = str(i.new_text)
      fs.writeFileSync(file, before.slice(0, at) + newText + before.slice(at + oldText.length))
      const diff = editDiff(before, at, oldText, newText)
      return { content: `Edited ${rel(ctx.cwd, file)}`, diff, note: count(diff, '-') ? `+${count(diff, '+')} −${count(diff, '-')}` : `+${count(diff, '+')}` }
    },
  },
  {
    kind: 'edit',
    spec: {
      name: 'write_file',
      description: 'Create a file or replace its whole content. Prefer edit_file for changes to existing files.',
      parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
    },
    describe: (i) => ['Write', str(i.path)],
    async run(i, ctx) {
      const file = resolve(ctx.cwd, i.path)
      const existed = fs.existsSync(file)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const content = str(i.content)
      fs.writeFileSync(file, content)
      const n = content ? content.split('\n').length : 0
      return { content: `${existed ? 'Replaced' : 'Created'} ${rel(ctx.cwd, file)} (${n} lines)`, note: existed ? `${n} lines` : `new · ${n} lines` }
    },
  },
  {
    kind: 'read',
    spec: {
      name: 'list_files',
      description: 'List files in the project, optionally filtered by a glob like "src/**/*.ts". Skips .git, node_modules and build output.',
      parameters: { type: 'object', properties: { glob: { type: 'string' } } },
    },
    describe: (i) => ['List', str(i.glob) || '.'],
    async run(i, ctx) {
      const all = walk(ctx.cwd, 20_000).map((f) => rel(ctx.cwd, f).split(path.sep).join('/'))
      const glob = str(i.glob)
      const files = glob ? all.filter((f) => globToRegExp(glob).test(f)) : all
      return { content: clip(files.slice(0, 1000).join('\n') + (files.length > 1000 ? `\n… ${files.length - 1000} more` : '')) || '(no files)', note: plural(files.length, 'file') }
    },
  },
  {
    kind: 'read',
    spec: {
      name: 'search',
      description: 'Search file contents with a regular expression. Returns file:line: text.',
      parameters: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string', description: 'folder or file, default the project' } }, required: ['pattern'] },
    },
    describe: (i) => ['Search', `${str(i.pattern)}${i.path ? `  in ${str(i.path)}` : ''}`],
    async run(i, ctx) {
      const pattern = str(i.pattern)
      const target = resolve(ctx.cwd, i.path ?? '.')
      const rg = await new Promise<string | null>((done) =>
        execFile('rg', ['--line-number', '--no-heading', '--color', 'never', '--max-count', '50', '-e', pattern, target], { cwd: ctx.cwd, maxBuffer: 8 * 1024 * 1024 }, (err, out) =>
          done(err && (err as NodeJS.ErrnoException).code === 'ENOENT' ? null : out ?? ''),
        ),
      )
      let hits: string[]
      if (rg !== null) hits = rg.split('\n').filter(Boolean).map((l) => (l.startsWith(ctx.cwd) ? rel(ctx.cwd, l.slice(0, l.indexOf(':'))) + l.slice(l.indexOf(':')) : l))
      else {
        const re = new RegExp(pattern)
        hits = []
        const files = fs.statSync(target).isFile() ? [target] : walk(target, 20_000)
        for (const f of files) {
          let text: string
          try {
            if (fs.statSync(f).size > 1024 * 1024) continue
            text = fs.readFileSync(f, 'utf8')
          } catch {
            continue
          }
          text.split('\n').forEach((line, k) => {
            if (hits.length < 500 && re.test(line)) hits.push(`${rel(ctx.cwd, f)}:${k + 1}: ${line.trim().slice(0, 200)}`)
          })
        }
      }
      return { content: clip(hits.slice(0, 500).join('\n')) || 'No matches.', note: plural(hits.length, 'match', 'matches') }
    },
  },
  {
    kind: 'bash',
    spec: {
      name: 'bash',
      description: 'Run a shell command in the project folder. Output is clipped. Use it for tests, builds and git.',
      parameters: { type: 'object', properties: { command: { type: 'string' }, timeout: { type: 'number', description: 'seconds, default 120' } }, required: ['command'] },
    },
    describe: (i) => ['Run', str(i.command).split('\n')[0]],
    run(i, ctx) {
      const command = str(i.command)
      const seconds = Math.min(600, Number(i.timeout) || 120)
      return new Promise((done) => {
        const win = process.platform === 'win32'
        const child = spawn(win ? 'powershell.exe' : 'bash', win ? ['-NoProfile', '-Command', command] : ['-c', command], { cwd: ctx.cwd, env: withoutSecretEnv(process.env) })
        let out = ''
        const add = (b: Buffer): void => {
          out += b.toString()
          if (out.length > MAX_OUTPUT * 4) out = clip(out, MAX_OUTPUT * 2)
        }
        child.stdout.on('data', add)
        child.stderr.on('data', add)
        const kill = (): void => void child.kill('SIGTERM')
        const timer = setTimeout(kill, seconds * 1000)
        ctx.signal?.addEventListener('abort', kill, { once: true })
        child.on('error', (e) => {
          clearTimeout(timer)
          done({ content: `Could not start the shell: ${e.message}`, isError: true, note: 'failed' })
        })
        child.on('close', (code, sig) => {
          clearTimeout(timer)
          const body = clip(out.trim()) || '(no output)'
          if (sig) return done({ content: `${body}\n[stopped: ${ctx.signal?.aborted ? 'interrupted' : `timeout after ${seconds}s`}]`, isError: true, note: 'stopped' })
          done({ content: `${body}\n[exit ${code}]`, isError: code !== 0, note: code === 0 ? '✓ exit 0' : `✕ exit ${code}` })
        })
      })
    },
  },
  {
    kind: 'web',
    spec: {
      name: 'web_fetch',
      description:
        'Read a web page (docs, an issue, a changelog) as plain text. Only for URLs the user gave or that you found in the project or in earlier pages; do not guess URLs.',
      parameters: { type: 'object', properties: { url: { type: 'string', description: 'full http(s) URL' } }, required: ['url'] },
    },
    describe: (i) => ['Fetch', str(i.url)],
    async run(i, ctx) {
      const url = parseUrl(str(i.url))
      if (typeof url === 'string') return { content: url, isError: true }
      const page = await fetchPage(url, ctx.signal)
      const head = page.finalUrl !== url.href ? `(redirected to ${page.finalUrl})\n\n` : ''
      if (page.status >= 400) return { content: `${head}HTTP ${page.status}\n${clip(page.text, 2000)}`, isError: true, note: `✕ ${page.status}` }
      return { content: head + (clip(page.text) || '(empty page)'), note: `${Math.round(page.text.length / 1000)}k chars` }
    },
  },
  {
    kind: 'memory',
    spec: {
      name: 'remember',
      description:
        'Save one short, lasting fact about this project for future sessions (a convention, a decision, where something lives). Not for things only this task needs.',
      parameters: { type: 'object', properties: { note: { type: 'string' } }, required: ['note'] },
    },
    describe: (i) => ['Remember', str(i.note)],
    async run(i, ctx) {
      const note = str(i.note).replace(/\s+/g, ' ').trim()
      if (!note) return { content: 'Empty note.', isError: true }
      ctx.remember(note)
      return { content: 'Saved.', note: 'memory +1' }
    },
  },
  {
    kind: 'todo',
    spec: {
      name: 'todo_write',
      description:
        'Keep a todo list for work with several steps, so you and the user can follow progress. Send the whole list each time: mark one item in_progress before you start it and completed right after it is done. Skip it for small, single-step tasks.',
      parameters: {
        type: 'object',
        properties: {
          todos: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                content: { type: 'string', description: 'What to do, as a short imperative.' },
                status: { type: 'string', enum: TODO_STATUS },
              },
              required: ['content', 'status'],
            },
          },
        },
        required: ['todos'],
      },
    },
    describe: (i) => ['Todos', Array.isArray(i.todos) ? `${i.todos.length} items` : ''],
    async run(i, ctx) {
      const todos = parseTodos(i.todos)
      if (typeof todos === 'string') return { content: todos, isError: true }
      ctx.setTodos?.(todos)
      const done = todos.filter((t) => t.status === 'completed').length
      return { content: `Todo list updated (${done}/${todos.length} done).`, note: `${done}/${todos.length} done` }
    },
  },
  {
    kind: 'plan',
    spec: {
      name: 'exit_plan_mode',
      description:
        'Only in plan mode: when your plan is ready, present it here (Markdown, concrete steps and the files you will change). The user approves it, then you may start editing; or they ask for changes and you keep planning.',
      parameters: { type: 'object', properties: { plan: { type: 'string' } }, required: ['plan'] },
    },
    describe: () => ['Plan', 'ready for review'],
    // handled by the agent, which asks the user
    async run() {
      return { content: 'Handled by the agent.' }
    },
  },
]

export const toolByName = (name: string): Tool | undefined => TOOLS.find((t) => t.spec.name === name)
