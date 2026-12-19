import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { Box, measureElement, Static, Text, useApp, useInput, useWindowSize, type DOMElement } from 'ink'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Agent, errorText, MODE_LABEL, MODES, type AgentEvent, type Answer, type ApprovalRequest, type Mode } from '../agent.js'
import { COMMANDS } from '../commands.js'
import { Sessions, type History } from '../sessions.js'
import { commandMatches, type SettingsStore } from '../settings.js'
import { contextBar } from '../context.js'
import { PRESETS, removeKey } from '../config.js'
import { skillDirs } from '../skills.js'
import { expandMentions, projectFiles } from '../mentions.js'
import { conversationMarkdown } from '../export.js'
import { expandCommand, findCommands, type CustomCommand } from '../custom-commands.js'
import type { DiffLine, Todo } from '../tools.js'
import { Approval } from './Approval.js'
import { Markdown } from './markdown.js'
import { Diff, Note, TodoList } from './parts.js'
import { Pick, type PickItem } from './Pick.js'
import { Prompt } from './Prompt.js'
import { Config } from './Config.js'
import { Setup } from './Setup.js'
import { CompactHeader, StartBox, type StartInfo } from './StartBox.js'
import { C } from './theme.js'

type Item =
  | { id: number; kind: 'start' }
  | { id: number; kind: 'user'; text: string }
  | { id: number; kind: 'text'; text: string }
  | { id: number; kind: 'tool'; verb: string; target: string; note?: string; diff?: DiffLine[]; ok: boolean }
  | { id: number; kind: 'group'; text: string }
  | { id: number; kind: 'blocked'; verb: string; target: string; reason: string; detail?: string[] }
  | { id: number; kind: 'notice'; tone: 'info' | 'warn' | 'error'; text: string }
  | { id: number; kind: 'done'; seconds: number; tokens: number }

type NewItem = Item extends infer T ? (T extends Item ? Omit<T, 'id'> : never) : never

// Reading, listing, searching and loading skills are folded into one grey line, like other CLIs do
const QUIET = new Set(['read_file', 'list_files', 'search', 'use_skill'])
type Group = { read: number; list: number; search: number; skill: string[]; failed: number }
const emptyGroup = (): Group => ({ read: 0, list: 0, search: 0, skill: [], failed: 0 })
export function groupText(g: Group): string {
  const n = (k: number, one: string, many: string): string => `${k} ${k === 1 ? one : many}`
  const parts = [
    g.read ? `read ${n(g.read, 'file', 'files')}` : '',
    g.search ? `searched ${n(g.search, 'pattern', 'patterns')}` : '',
    g.list ? `listed files${g.list > 1 ? ` ${g.list}×` : ''}` : '',
    g.skill.length ? `loaded skill ${g.skill.join(', ')}` : '',
  ].filter(Boolean)
  const text = parts.join(', ')
  return (text.charAt(0).toUpperCase() + text.slice(1)) + (g.failed ? ` (${g.failed} failed)` : '')
}

let nextId = 0
const tokens = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n))
const SPIN = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']

const KEYS = [
  ['⇧Tab', 'change how much it may do without asking'],
  ['Esc', 'interrupt the agent, close a menu'],
  ['↑ ↓', 'earlier prompts'],
  ['\\ Enter', 'new line in the prompt'],
  ['Ctrl+C', 'interrupt, twice to quit'],
]

const REVIEW_PROMPT =
  'Review the uncommitted changes in this repository (git diff and new files). Look for bugs, missing edge cases, leftover debug code and anything that would break the build. List concrete findings with file and line, most important first. Do not change any files.'
const COMMIT_PROMPT =
  'Look at git status and the diff. Write a short commit message in the style of this repository’s recent commits (git log -5), stage only the files that belong to this change, and commit.'

const INIT_PROMPT =
  'Look around this project: the README, the build and test setup, the folder layout, conventions. Then save the most useful lasting facts with remember (at most 10 short notes) and give me a two-line summary.'

export function App({
  initialAgent,
  info: info_,
  firstPrompt,
  connect,
  sessions,
  history,
  settings,
  session: given,
}: {
  initialAgent: Agent | null
  info: StartInfo
  firstPrompt?: string
  connect: (spec: string, previous: Agent | null) => Agent | { error: string }
  sessions: Sessions
  history: History
  settings: SettingsStore
  session?: { id: string; started?: string; title?: string; turns: number }
}) {
  const [agent, setAgent] = useState<Agent | null>(initialAgent)
  const [setup, setSetup] = useState(!initialAgent)
  const [model, setModel] = useState({ name: info_.model, provider: info_.provider })
  const { exit } = useApp()
  const { columns, rows } = useWindowSize()
  // full window width: one column of margin on each side plus one spare, so no line touches the right edge and wraps
  const width = Math.max(24, columns - 3)
  // On a resize, earlier output (start box, transcript) was drawn for the old width: clear the screen
  // and draw everything again at the new width, like Claude Code does
  const [redraw, setRedraw] = useState(0)
  const lastColumns = useRef(columns)
  useEffect(() => {
    if (columns === lastColumns.current) return
    const t = setTimeout(() => {
      lastColumns.current = columns
      process.stdout.write('\x1b[2J\x1b[3J\x1b[H')
      setRedraw((n) => n + 1)
    }, 120)
    return () => clearTimeout(t)
  }, [columns])
  const [items, setItems] = useState<Item[]>([{ id: nextId++, kind: 'start' }])
  const [live, setLive] = useState('')
  const [running, setRunning] = useState<{ verb: string; target: string; tool: string } | null>(null)
  const groupRef = useRef<Group>(emptyGroup())
  const [group, setGroup] = useState<Group | null>(null)
  const flushGroup = (): void => {
    const g = groupRef.current
    if (g.read + g.list + g.search + g.skill.length === 0) return
    push({ kind: 'group', text: groupText(g) })
    groupRef.current = emptyGroup()
    setGroup(null)
  }
  const [busy, setBusy] = useState(false)
  const [config, setConfig] = useState(false)
  // MCP servers connect in the background: redraw when one is ready
  const [, setMcpTick] = useState(0)
  // …and say once in the transcript when a server is ready or failed (otherwise only /mcp would show it)
  const mcpReported = useRef(new Map<string, string>())
  useEffect(
    () =>
      agent?.mcp?.onChange(() => {
        setMcpTick((n) => n + 1)
        for (const s of agent.mcp?.servers.values() ?? []) {
          if (s.status === 'connecting' || mcpReported.current.get(s.name) === s.status) continue
          const before = mcpReported.current.get(s.name)
          mcpReported.current.set(s.name, s.status)
          if (s.status === 'failed') push({ kind: 'notice', tone: 'warn', text: `MCP server ${s.name} failed: ${(s.error ?? '').slice(0, 160)}  (/mcp)` })
          else if (s.status === 'ready' && before !== undefined) push({ kind: 'notice', tone: 'info', text: `MCP server ${s.name} connected · ${s.tools.length === 1 ? '1 tool' : `${s.tools.length} tools`}` })
          else if (s.status === 'ready') push({ kind: 'notice', tone: 'info', text: `MCP server ${s.name} connected · ${s.tools.length === 1 ? '1 tool' : `${s.tools.length} tools`}` })
        }
      }),
    [agent],
  )
  const [overlay, setOverlay] = useState<{ title: string; items: PickItem[]; empty: string; onPick: (id: string) => void } | null>(null)
  const session = useRef({ id: given?.id ?? Sessions.newId(), started: given?.started ?? new Date().toISOString(), title: given?.title ?? '' })
  const [approval, setApproval] = useState<{ req: ApprovalRequest; resolve: (a: Answer) => void } | null>(null)
  const [mode, setMode] = useState(agent?.mode ?? 'ask')
  const [todos, setTodos] = useState<Todo[]>([])
  // the user's own slash commands; read again after each task, so new files show up
  const [custom, setCustom] = useState<CustomCommand[]>(() => findCommands(agent?.root ?? process.cwd()))
  const [tick, setTick] = useState(0)
  const [ctrlC, setCtrlC] = useState(false)
  const liveRef = useRef('')
  const started = useRef(0)
  const failed = useRef(false)

  const push = (item: NewItem): void => setItems((list) => [...list, { ...item, id: nextId++ } as Item])

  useEffect(() => {
    if (!busy) return
    const t = setInterval(() => setTick((n) => n + 1), 90)
    return () => clearInterval(t)
  }, [busy])

  const onEvent = (e: AgentEvent): void => {
    if (e.type === 'text') {
      if (!liveRef.current) flushGroup()
      liveRef.current += e.delta
      setLive(liveRef.current)
    } else if (e.type === 'text-end') {
      const text = liveRef.current.trim()
      liveRef.current = ''
      setLive('')
      if (text) push({ kind: 'text', text })
    } else if (e.type === 'tool') {
      if (!QUIET.has(e.tool)) flushGroup()
      setRunning({ verb: e.verb, target: e.target, tool: e.tool })
    } else if (e.type === 'tool-done') {
      setRunning((cur) => {
        if (cur && QUIET.has(cur.tool)) {
          const g = groupRef.current
          if (cur.tool === 'read_file') g.read++
          else if (cur.tool === 'list_files') g.list++
          else if (cur.tool === 'search') g.search++
          else g.skill.push(cur.target)
          if (e.outcome.isError) g.failed++
          setGroup({ ...g })
        } else if (cur) push({ kind: 'tool', verb: cur.verb, target: cur.target, note: e.outcome.note, diff: e.outcome.diff, ok: !e.outcome.isError })
        return null
      })
    } else if (e.type === 'todos') {
      setTodos(e.todos)
    } else if (e.type === 'mode') {
      setMode(e.mode)
    } else if (e.type === 'blocked') {
      flushGroup()
      push({ kind: 'blocked', verb: e.verb, target: e.target, reason: e.reason, detail: e.detail })
    } else {
      flushGroup()
      if (e.tone === 'error') failed.current = true
      push({ kind: 'notice', tone: e.tone, text: e.text })
    }
  }

  const save = (a: Agent): void => {
    if (!a.messages.length) return
    try {
      sessions.save({ ...session.current, updated: new Date().toISOString(), model: a.provider.model, messages: a.messages })
    } catch {
      // saving is best effort
    }
  }

  const send = async (prompt: string, shown = prompt): Promise<void> => {
    if (!agent) {
      setSetup(true)
      return
    }
    if (!session.current.title) session.current.title = shown.slice(0, 80)
    push({ kind: 'user', text: shown })
    // @files and dropped image paths go along with the prompt
    const extra = expandMentions(prompt, agent.cwd)
    if (extra.attached.length) push({ kind: 'notice', tone: 'info', text: `Attached ${extra.attached.join(', ')}` })
    if (extra.skipped.length) push({ kind: 'notice', tone: 'warn', text: `Not attached: ${extra.skipped.join(', ')}` })
    setBusy(true)
    started.current = Date.now()
    failed.current = false
    const before = agent.usage.input + agent.usage.output
    await agent.run(
      extra.text,
      {
        onEvent,
        ask: (req) => new Promise<Answer>((resolve) => setApproval({ req, resolve })),
      },
      extra.images,
    )
    flushGroup()
    setBusy(false)
    setMode(agent.mode)
    setCustom(findCommands(agent.root))
    save(agent)
    if (!failed.current) push({ kind: 'done', seconds: (Date.now() - started.current) / 1000, tokens: agent.usage.input + agent.usage.output - before })
  }

  const git = (args: string[]): Promise<string> =>
    new Promise((resolve) => execFile('git', args, { cwd: agent?.cwd ?? process.cwd(), encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }, (err, out) => resolve(err ? '' : out)))

  const command = async (line: string): Promise<void> => {
    const [name, ...rest] = line.split(/\s+/)
    const arg = rest.join(' ').trim()
    const info = (text: string): void => push({ kind: 'notice', tone: 'info', text })
    switch (name) {
      case '/exit':
      case '/quit':
        return exit()
      case '/help':
        return info(
          [
            ...COMMANDS.map((c) => `${(c.name + (c.args ? ' ' + c.args : '')).padEnd(22)} ${c.description}`),
            ...(custom.length ? ['', 'Your commands (.opencognit/commands, .claude/commands)', ...custom.map((c) => `${(c.name + (c.args ? ' ' + c.args : '')).padEnd(22)} ${c.description}`)] : []),
            '',
            ...KEYS.map(([k, v]) => `${k.padEnd(22)} ${v}`),
          ].join('\n'),
        )
      case '/export': {
        if (!agent?.messages.length) return info('Nothing to export yet.')
        const stamp = new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-')
        const file = path.resolve(agent.cwd, arg || `opencognit-${stamp}.md`)
        try {
          fs.writeFileSync(file, conversationMarkdown(agent.messages, { title: session.current.title, model: agent.provider.model, cwd: agent.cwd, date: new Date() }))
        } catch (err) {
          return push({ kind: 'notice', tone: 'error', text: `Could not write ${file}: ${errorText(err)}` })
        }
        return info(`Saved to ${file}`)
      }
      case '/clear':
        if (agent) {
          agent.messages = []
          agent.todos = []
        }
        setTodos([])
        session.current = { id: Sessions.newId(), started: new Date().toISOString(), title: '' }
        return info('Fresh conversation. Memory stays.')
      case '/model':
        return setSetup(true)
      case '/logout': {
        // without a name: the provider of the current model
        const provider = arg || (Object.entries(PRESETS).find(([, p]) => p.label === model.provider)?.[0] ?? '')
        if (!provider) return info('Name the provider, e.g. /logout openrouter')
        return removeKey(provider)
          ? info(`Saved key for ${PRESETS[provider]?.label ?? provider} removed from this computer. Add a new one with /model.`)
          : push({ kind: 'notice', tone: 'warn', text: `No saved key for ${provider}.` })
      }
      case '/config':
      case '/settings':
        return setConfig(true)
      case '/allow':
      case '/deny': {
        const key = name === '/allow' ? 'allow' : 'deny'
        if (!arg) return info(`Give a command, e.g. ${name} npm test   (see /config for the lists)`)
        settings.addTo('project', key, arg)
        return info(`${key === 'allow' ? 'Runs without asking' : 'Always refused'} from now on in this project: ${arg}${key === 'allow' && settings.get().deny.some((p) => commandMatches(p, arg)) ? '  (but a deny entry still wins)' : ''}`)
      }
      case '/mode': {
        if (!agent) return setSetup(true)
        const next = (MODES as string[]).includes(arg) ? (arg as Mode) : MODES[(MODES.indexOf(agent.mode) + 1) % MODES.length]
        agent.mode = next
        setMode(next)
        return info(`Now: ${MODE_LABEL[next]}. Guardrail matches always ask.`)
      }
      case '/context': {
        if (!agent) return setSetup(true)
        const est = (s: string): number => Math.round(s.length / 4)
        const system = est(agent.systemPrompt())
        const tools = est(JSON.stringify(agent.mcp?.tools() ?? [])) + 1500
        const history = est(JSON.stringify(agent.messages))
        const size = agent.contextWindow
        const used = agent.context || system + tools + history
        const row = (label: string, n: number): string => `${label.padEnd(26)} ${tokens(n).padStart(7)}${size ? `   ${((n / size) * 100).toFixed(1)} %` : ''}`
        return info(
          [
            size ? `${contextBar(used, size, 20).filled}${contextBar(used, size, 20).empty}  ${contextBar(used, size).percent} % of ${tokens(size)} tokens` : `${tokens(used)} tokens (context window of ${agent.provider.model} unknown, set it in /config)`,
            '',
            row('instructions and memory', system),
            row('tools (incl. MCP)', tools),
            row('conversation', history),
            '',
            agent.context ? `Measured on the last request: ${tokens(agent.context)} tokens. Estimates above are rough (≈ 4 characters per token).` : 'Estimates (≈ 4 characters per token); the real count comes with the first answer.',
            size ? 'Above 85 % the conversation is summarized automatically before the next task (or now with /compact).' : '',
          ]
            .filter((l, i, a) => l || a[i - 1])
            .join('\n'),
        )
      }
      case '/skills': {
        const list = agent?.skills() ?? []
        return info(
          list.length
            ? list.map((s) => `${s.name.padEnd(28)} ${s.source.padEnd(8)} ${s.description.slice(0, 90)}`).join('\n') + `\n\nThe agent loads a skill when a task matches. Folders searched:\n${skillDirs(agent?.root ?? process.cwd()).map((d) => '  ' + d.dir).join('\n')}`
            : `No skills found. Put a folder with a SKILL.md into one of these:\n${skillDirs(agent?.root ?? process.cwd()).map((d) => '  ' + d.dir).join('\n')}`,
        )
      }
      case '/mcp': {
        const servers = [...(agent?.mcp?.servers.values() ?? [])]
        const mark = { ready: '●', connecting: '◌', failed: '✕', off: '○' } as const
        // with servers: a picker, Enter switches one on or off (saved for this project)
        if (servers.length && agent?.mcp) {
          const hub = agent.mcp
          return setOverlay({
            title: 'MCP servers · Enter switches on/off',
            empty: '',
            items: servers.map((s) => ({
              id: s.name,
              label: `${mark[s.status]} ${s.name}`,
              detail: `${s.status === 'ready' ? (s.tools.length === 1 ? '1 tool' : `${s.tools.length} tools`) : s.status}${s.error ? ` · ${s.error.slice(0, 60)}` : ''} · ${s.source}${s.status === 'ready' && s.tools.length ? ` · ${s.tools.map((t) => t.tool).join(', ').slice(0, 80)}` : ''}`,
            })),
            onPick: (name) => {
              setOverlay(null)
              const on = hub.servers.get(name)?.status === 'off'
              if (on) settings.removeFrom('disabledMcp', name)
              else settings.addTo('project', 'disabledMcp', name)
              info(`${on ? 'Connecting' : 'Switched off'}: MCP server ${name}${on ? ' …' : ' (for this project)'}`)
              void hub.setEnabled(name, on)
            },
          })
        }
        return info(
          servers.length
            ? servers
                .map((s) => `${mark[s.status]} ${s.name.padEnd(22)} ${s.status === 'ready' ? (s.tools.length === 1 ? '1 tool' : `${s.tools.length} tools`) : s.status}${s.error ? `  ${s.error.slice(0, 120)}` : ''}   (${s.source})${s.status === 'ready' && s.tools.length ? '\n    ' + s.tools.map((t) => t.tool).join(', ').slice(0, 300) : ''}`)
                .join('\n')
            : 'No MCP servers configured.\n\nAdd them to .mcp.json in the project (same format as Claude Code) or to "mcpServers" in .opencognit/settings.json:\n  { "mcpServers": { "github": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"] } } }\nRemote servers: { "url": "https://…/mcp", "headers": { "Authorization": "Bearer …" } }',
        )
      }
      case '/memory': {
        const list = agent?.memory.notes() ?? []
        return info(list.length ? list.map((n, i) => `${String(i + 1).padStart(3)}  ${n.date}  ${n.text}`).join('\n') + '\n\nRemove one with /forget <number>.' : 'Nothing saved for this project yet. Try /init.')
      }
      case '/forget': {
        const n = Number(arg)
        const gone = agent && Number.isInteger(n) && n > 0 ? agent.memory.remove(n) : null
        return gone ? info(`Forgot: ${gone}`) : push({ kind: 'notice', tone: 'warn', text: 'Give the number from /memory, e.g. /forget 3' })
      }
      case '/rules':
        return info(
          `${agent?.ruleCount ?? info_.rules} guardrail rules check every shell command, unpacked first (bash -c, eval, $(…), chains).\nReading credentials, uploading files, and writing git hooks or shell startup files always ask, in every mode.\nCommits are scanned for secrets before they run. Switch single rules on or off in /config.\n${agent?.allowedRules.length ? `Allowed for good in this project: ${agent.allowedRules.join(', ')}` : 'Nothing allowed for good in this project.'}`,
        )
      case '/cost': {
        if (!agent) return setSetup(true)
        const u = agent.usage
        return info(`This session: ${tokens(u.input)} input · ${tokens(u.output)} output tokens\nLast request: ${tokens(agent.context)} tokens of context\nModel: ${agent.provider.model} via ${agent.provider.label}`)
      }
      case '/undo': {
        if (!agent) return setSetup(true)
        const r = agent.undo()
        if (!r) return info('Nothing to undo: the agent has not changed any files yet.')
        save(agent)
        return info(`Undone. ${[...r.restored.map((f) => `restored ${f}`), ...r.removed.map((f) => `removed ${f}`)].join(' · ')}`)
      }
      case '/diff': {
        const stat = (await git(['diff', 'HEAD', '--stat', '--color=never'])).trim()
        const fresh = (await git(['ls-files', '--others', '--exclude-standard'])).trim()
        if (!stat && !fresh) return info('No changes in the working tree.')
        return info([stat, fresh ? `new files:\n${fresh.split('\n').map((f) => `  ${f}`).join('\n')}` : ''].filter(Boolean).join('\n\n'))
      }
      case '/review':
        if (!agent) return setSetup(true)
        return send(REVIEW_PROMPT, '/review')
      case '/commit':
        if (!agent) return setSetup(true)
        return send(COMMIT_PROMPT + (arg ? ` Use this as the message: ${arg}` : ''), line)
      case '/init':
        if (!agent) return setSetup(true)
        return send(INIT_PROMPT, '/init')
      case '/compact': {
        if (!agent) return setSetup(true)
        if (agent.messages.length < 2) return info('Nothing to compact yet.')
        setBusy(true)
        try {
          const summary = await agent.compact()
          save(agent)
          info(`Conversation compacted. It continues from this summary:\n\n${summary.split('\n').slice(0, 12).join('\n')}${summary.split('\n').length > 12 ? '\n…' : ''}`)
        } catch (err) {
          push({ kind: 'notice', tone: 'error', text: errorText(err) })
        } finally {
          setBusy(false)
        }
        return
      }
      case '/resume': {
        const list = sessions.list().filter((x) => x.id !== session.current.id)
        const ago = (iso: string): string => {
          const m = Math.round((Date.now() - Date.parse(iso)) / 60000)
          return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`
        }
        return setOverlay({
          title: 'Resume a conversation',
          empty: 'No earlier conversations in this project.',
          items: list.map((x) => ({ id: x.id, label: x.title || '(untitled)', detail: `${ago(x.updated)} · ${x.turns} prompts · ${x.model}` })),
          onPick: (id) => {
            setOverlay(null)
            const s = sessions.load(id)
            if (!s || !agent) return
            agent.messages = s.messages
            session.current = { id: s.id, started: s.started, title: s.title }
            const lastText = [...s.messages].reverse().find((m) => m.role === 'assistant' && m.text.trim())
            info(`Resumed “${s.title}” (${s.messages.filter((m) => m.role === 'user').length} prompts).`)
            if (lastText && lastText.role === 'assistant') push({ kind: 'text', text: lastText.text.trim() })
          },
        })
      }
      default: {
        const own = custom.find((c) => c.name === name)
        if (own) return send(expandCommand(own, arg), line)
        return push({ kind: 'notice', tone: 'warn', text: `Unknown command ${name}. Type / to see them all.` })
      }
    }
  }

  const submit = (line: string): void => {
    history.add(line)
    if (line.startsWith('/')) {
      // commands that hand a task to the agent show themselves when the task starts
      const first = line.split(/\s+/)[0]
      if (!['/review', '/commit', '/init'].includes(first) && !custom.some((c) => c.name === first)) push({ kind: 'user', text: line })
      void command(line)
    }
    else void send(line)
  }

  useEffect(() => {
    if (given?.turns) push({ kind: 'notice', tone: 'info', text: `Continuing “${given.title}” (${given.turns} prompts).` })
    if (firstPrompt) void send(firstPrompt)
  }, [])

  const onSetup = (spec: string): void => {
    setSetup(false)
    const next = connect(spec, agent)
    if ('error' in next) return push({ kind: 'notice', tone: 'error', text: next.error })
    setAgent(next)
    setMode(next.mode)
    setModel({ name: next.provider.model, provider: next.provider.label })
    push({ kind: 'notice', tone: 'info', text: `Using ${next.provider.model} via ${next.provider.label}. Change it any time with /model.` })
  }

  // Keys that work everywhere; the prompt, setup and pickers handle their own
  useInput((ch, key) => {
    if (key.ctrl && ch === 'c') {
      if (busy && agent) return agent.interrupt()
      if (ctrlC) return exit()
      setCtrlC(true)
      setTimeout(() => setCtrlC(false), 1500)
      return
    }
    if (setup || overlay || config) return
    if (approval) {
      const answer = ch === 'y' ? 'once' : ch === 'a' ? 'always' : ch === 'n' || key.escape ? 'no' : null
      if (answer) {
        approval.resolve(answer)
        setApproval(null)
      }
      return
    }
    if (key.escape && busy) return agent?.interrupt()
    if (key.tab && key.shift && agent) {
      agent.mode = MODES[(MODES.indexOf(agent.mode) + 1) % MODES.length]
      setMode(agent.mode)
    }
  })

  // Keep the prompt at the bottom of the window like Claude Code: while the transcript is shorter than
  // the window, an empty spacer fills the gap. Each printed item reports its height once (per width).
  const heights = useRef(new Map<string, number>())
  const [, setMeasured] = useState(0)
  const onHeight = (key: string, h: number): void => {
    if (heights.current.get(key) === h) return
    heights.current.set(key, h)
    setMeasured((n) => n + 1)
  }
  let printed = 0
  let pending = false
  for (const item of items) {
    const h = heights.current.get(`${item.id}:${width}`)
    if (h === undefined) pending = true
    printed += h ?? 0
  }
  // while a new item is not measured yet, no filler: otherwise that frame overflows and scrolls the header away
  const fill = pending ? 0 : Math.max(0, rows - printed - 1)
  const inputActive = !busy && !approval && !setup && !overlay && !config

  return (
    <Box flexDirection="column">
      <Static key={redraw} items={items}>
        {(item) => (
          <Measured key={item.id} id={`${item.id}:${width}`} onHeight={onHeight}>
            <ItemView item={item} info={info_} width={width} />
          </Measured>
        )}
      </Static>
      {/* the layout puts the empty space above the prompt in the same frame, so nothing overflows */}
      <Box flexDirection="column" minHeight={fill}>
      <Box flexGrow={1} />
      <Box paddingX={1} flexDirection="column">
        {live ? (
          <Box marginTop={1} width={width}>
            <Markdown text={live} />
          </Box>
        ) : null}
        {group ? (
          <Box marginTop={1}>
            <Text color={C.faint} wrap="truncate-end">{`  ${groupText(group)} …`}</Text>
          </Box>
        ) : null}
        {running ? (
          <Text>
            <Text color={C.gold}>{SPIN[tick % SPIN.length]} </Text>
            <Text color={C.muted}>{running.verb.padEnd(11)}</Text>
            <Text color={C.text}>{running.target}</Text>
          </Text>
        ) : null}
        {todos.length && (busy || todos.some((t) => t.status !== 'completed')) ? (
          <Box marginTop={1}>
            <TodoList todos={todos} width={width} />
          </Box>
        ) : null}
        {approval ? (
          <Box marginTop={1}>
            <Approval req={approval.req} width={width} />
          </Box>
        ) : null}
        {busy && !running && !approval && !live ? (
          <Box marginTop={1}>
            <Text color={C.gold}>{SPIN[tick % SPIN.length]} </Text>
            <Text color={C.faint}>thinking · Esc to interrupt</Text>
          </Box>
        ) : null}
        {setup ? (
          <Box marginTop={1}>
            <Setup width={width} onDone={onSetup} onCancel={agent ? () => setSetup(false) : undefined} />
          </Box>
        ) : null}
        {config ? (
          <Box marginTop={1}>
            <Config
              store={settings}
              width={width}
              model={model.name ? `${model.name} · ${model.provider}` : ''}
              onModel={() => {
                setConfig(false)
                setSetup(true)
              }}
              onMode={(m) => {
                if (agent) agent.mode = m
                setMode(m)
              }}
              onContextWindow={(n) => {
                if (agent) agent.contextWindow = n ?? agent.contextWindow
                setMeasured((x) => x + 1)
              }}
              onClose={() => setConfig(false)}
            />
          </Box>
        ) : null}
        {overlay ? (
          <Box marginTop={1}>
            <Pick title={overlay.title} items={overlay.items} empty={overlay.empty} width={width} onPick={overlay.onPick} onCancel={() => setOverlay(null)} />
          </Box>
        ) : null}
        <Box marginTop={1}>
          <Prompt width={width} active={inputActive} dim={!inputActive} history={history.entries} placeholder="Ask for a change, @ for files, / for commands" onSubmit={submit} files={() => projectFiles(agent?.cwd ?? process.cwd())} commands={custom} />
        </Box>
        <Box width={width} justifyContent="space-between" paddingX={1}>
          <Box flexShrink={0}>
            <Text wrap="truncate-end">
              <Text color={ctrlC ? C.warningText : C.muted}>{ctrlC ? 'Press Ctrl+C again to quit' : MODE_LABEL[mode]}</Text>
              {ctrlC || width < 70 ? null : <Text color={C.faint}> · ⇧Tab change</Text>}
            </Text>
          </Box>
          <Box flexShrink={1} marginLeft={2}>
            <StatusRight agent={agent} model={model.name} narrow={width < 70} />
          </Box>
        </Box>
      </Box>
      </Box>
    </Box>
  )
}

// Right side of the status line: model, context bar (when the window is known), tokens
function StatusRight({ agent, model, narrow }: { agent: Agent | null; model: string | null; narrow: boolean }) {
  if (!model || !agent) return <Text color={C.faint}>no model</Text>
  const size = agent.contextWindow
  const used = agent.context
  const total = agent.usage.input + agent.usage.output
  const mcp = agent.mcp?.tools().length ? `${[...(agent.mcp?.servers.values() ?? [])].filter((s) => s.status === 'ready').length} MCP · ` : ''
  if (!size)
    return (
      <Text color={C.faint} wrap="truncate-start">
        {narrow ? `${tokens(used)} context` : `${mcp}${model} · ${tokens(used)} context · ${tokens(total)} tokens`}
      </Text>
    )
  const { filled, empty, percent } = contextBar(used, size)
  const color = percent >= 85 ? C.danger : percent >= 65 ? C.warningText : C.gold
  return (
    <Text wrap="truncate-start">
      {narrow ? null : <Text color={C.faint}>{`${mcp}${model} · `}</Text>}
      <Text color={color}>{filled}</Text>
      <Text color="#3a3530">{empty}</Text>
      <Text color={percent >= 65 ? color : C.muted}>{` ${percent}%`}</Text>
      <Text color={C.faint}>{narrow ? '' : ` of ${tokens(size)} · ${tokens(total)} tokens`}</Text>
    </Text>
  )
}

// A printed item that tells its height once it has been laid out
function Measured({ id, onHeight, children }: { id: string; onHeight: (id: string, h: number) => void; children: ReactNode }) {
  const ref = useRef<DOMElement>(null)
  useLayoutEffect(() => {
    if (ref.current) onHeight(id, measureElement(ref.current).height)
  })
  return (
    <Box ref={ref} paddingX={1} flexDirection="column">
      {children}
    </Box>
  )
}

function ItemView({ item, info, width }: { item: Item; info: StartInfo; width: number }) {
  switch (item.kind) {
    case 'start':
      if (info.compact || width < 72)
        return (
          <Box marginBottom={1}>
            <CompactHeader info={info} width={width} />
          </Box>
        )
      return (
        <Box flexDirection="column">
          <StartBox info={info} width={width} />
          <Box marginTop={1} paddingLeft={1} flexWrap="wrap" width={width}>
            {[
              ['/', ' commands    '],
              ['/init', ' learn this project    '],
              ['/resume', ' earlier conversation    '],
              ['⇧Tab', ' approval mode'],
            ].map(([k, v]) => (
              <Box key={k}>
                <Text>
                  <Text color={C.gold}>{k}</Text>
                  <Text color={C.faint}>{v}</Text>
                </Text>
              </Box>
            ))}
          </Box>
        </Box>
      )
    case 'user':
      return (
        <Box marginTop={1}>
          <Text color={C.goldBright}>{'› '}</Text>
          <Text color={C.strong} bold>
            {item.text}
          </Text>
        </Box>
      )
    case 'text':
      return (
        <Box marginTop={1} width={width}>
          <Box width={2} flexShrink={0}>
            <Text color={C.strong}>●</Text>
          </Box>
          <Box flexDirection="column" width={width - 2}>
            <Markdown text={item.text} />
          </Box>
        </Box>
      )
    case 'group':
      return (
        <Box marginTop={1}>
          <Text color={C.faint} wrap="truncate-end">{`  ${item.text}`}</Text>
        </Box>
      )
    case 'tool':
      return (
        <Box flexDirection="column">
          <Text wrap="truncate-end">
            <Text color={item.ok ? C.success : C.danger}>● </Text>
            <Text color={C.muted}>{item.verb.padEnd(11)}</Text>
            <Text color={C.text}>{item.target}</Text>
            {item.note ? (
              <Text>
                {'  '}
                <Note note={item.note} />
              </Text>
            ) : null}
          </Text>
          {item.diff ? <Diff lines={item.diff} /> : null}
        </Box>
      )
    case 'blocked':
      return (
        <Box flexDirection="column">
          <Text wrap="truncate-end">
            <Text color={C.danger}>✕ </Text>
            <Text color={C.muted}>{item.verb.padEnd(11)}</Text>
            <Text color={C.text}>{item.target}</Text>
          </Text>
          <Box paddingLeft={4} flexDirection="column">
            {item.detail?.map((d, i) => (
              <Text key={i} color={C.danger}>
                {d}
              </Text>
            ))}
            <Text color={C.muted}>{item.reason}</Text>
          </Box>
        </Box>
      )
    case 'notice':
      return (
        <Box marginTop={1} paddingLeft={2}>
          <Text color={item.tone === 'error' ? C.danger : item.tone === 'warn' ? C.warningText : C.muted}>{item.text}</Text>
        </Box>
      )
    case 'done':
      return (
        <Box marginTop={1}>
          <Text>
            <Text color={C.faint}>{`  ${item.seconds >= 60 ? `${Math.floor(item.seconds / 60)}m ${Math.round(item.seconds % 60)}s` : `${item.seconds.toFixed(1)}s`} · ${tokens(item.tokens)} tokens`}</Text>
          </Text>
        </Box>
      )
  }
}
