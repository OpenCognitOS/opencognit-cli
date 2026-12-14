import { Box, Static, Text, useApp, useInput, useWindowSize } from 'ink'
import { useEffect, useRef, useState } from 'react'
import { Agent, MODE_LABEL, MODES, type AgentEvent, type Answer, type ApprovalRequest } from '../agent.js'
import type { DiffLine } from '../tools.js'
import { Approval } from './Approval.js'
import { Diff, Note, TitledBox } from './parts.js'
import { Setup } from './Setup.js'
import { StartBox, type StartInfo } from './StartBox.js'
import { C } from './theme.js'

type Item =
  | { id: number; kind: 'start' }
  | { id: number; kind: 'user'; text: string }
  | { id: number; kind: 'text'; text: string }
  | { id: number; kind: 'tool'; verb: string; target: string; note?: string; diff?: DiffLine[] }
  | { id: number; kind: 'blocked'; verb: string; target: string; reason: string; detail?: string[] }
  | { id: number; kind: 'notice'; tone: 'info' | 'warn' | 'error'; text: string }
  | { id: number; kind: 'done'; seconds: number; tokens: number }

type NewItem = Item extends infer T ? (T extends Item ? Omit<T, 'id'> : never) : never

let nextId = 0
const tokens = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n))
const SPIN = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']

export const HELP = [
  ['/init', 'look around and save what matters about this project'],
  ['/memory', 'what it remembers here'],
  ['/rules', 'guardrails and what you allowed'],
  ['/model', 'current model and how to change it'],
  ['/clear', 'start a fresh conversation'],
  ['/exit', 'quit (or Ctrl+C twice)'],
  ['⇧Tab', 'change how much it may do without asking'],
  ['Esc', 'interrupt the agent'],
]

const INIT_PROMPT =
  'Look around this project: the README, the build and test setup, the folder layout, conventions. Then save the most useful lasting facts with remember (at most 10 short notes) and give me a two-line summary.'

export function App({
  initialAgent,
  info,
  firstPrompt,
  connect,
}: {
  initialAgent: Agent | null
  info: StartInfo
  firstPrompt?: string
  connect: (spec: string, previous: Agent | null) => Agent | { error: string }
}) {
  const [agent, setAgent] = useState<Agent | null>(initialAgent)
  const [setup, setSetup] = useState(!initialAgent && !info.error?.startsWith('Unknown'))
  const [model, setModel] = useState({ name: info.model, provider: info.provider })
  const { exit } = useApp()
  const { columns } = useWindowSize()
  const width = Math.max(40, Math.min(columns - 2, 100))
  const [items, setItems] = useState<Item[]>([{ id: nextId++, kind: 'start' }])
  const [live, setLive] = useState('')
  const [running, setRunning] = useState<{ verb: string; target: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [input, setInput] = useState('')
  const [approval, setApproval] = useState<{ req: ApprovalRequest; resolve: (a: Answer) => void } | null>(null)
  const [mode, setMode] = useState(agent?.mode ?? 'ask')
  const [tick, setTick] = useState(0)
  const [ctrlC, setCtrlC] = useState(false)
  const liveRef = useRef('')
  const started = useRef(0)

  const push = (item: NewItem): void => setItems((list) => [...list, { ...item, id: nextId++ } as Item])

  useEffect(() => {
    if (!busy) return
    const t = setInterval(() => setTick((n) => n + 1), 90)
    return () => clearInterval(t)
  }, [busy])

  const onEvent = (e: AgentEvent): void => {
    if (e.type === 'text') {
      liveRef.current += e.delta
      setLive(liveRef.current)
    } else if (e.type === 'text-end') {
      const text = liveRef.current.trim()
      liveRef.current = ''
      setLive('')
      if (text) push({ kind: 'text', text })
    } else if (e.type === 'tool') setRunning({ verb: e.verb, target: e.target })
    else if (e.type === 'tool-done') {
      setRunning((cur) => {
        if (cur) push({ kind: 'tool', verb: cur.verb, target: cur.target, note: e.outcome.note, diff: e.outcome.diff })
        return null
      })
    } else if (e.type === 'blocked') push({ kind: 'blocked', verb: e.verb, target: e.target, reason: e.reason, detail: e.detail })
    else push({ kind: 'notice', tone: e.tone, text: e.text })
  }

  const send = async (prompt: string): Promise<void> => {
    if (!agent) {
      setSetup(true)
      return
    }
    push({ kind: 'user', text: prompt })
    setBusy(true)
    started.current = Date.now()
    const before = agent.usage.input + agent.usage.output
    await agent.run(prompt, {
      onEvent,
      ask: (req) => new Promise<Answer>((resolve) => setApproval({ req, resolve })),
    })
    setBusy(false)
    setMode(agent.mode)
    push({ kind: 'done', seconds: (Date.now() - started.current) / 1000, tokens: agent.usage.input + agent.usage.output - before })
  }

  const command = (line: string): boolean => {
    const [name] = line.split(/\s+/)
    switch (name) {
      case '/exit':
      case '/quit':
        exit()
        return true
      case '/help':
        push({ kind: 'notice', tone: 'info', text: HELP.map(([k, v]) => `${k.padEnd(9)} ${v}`).join('\n') })
        return true
      case '/clear':
        if (agent) agent.messages = []
        push({ kind: 'notice', tone: 'info', text: 'Fresh conversation. Memory stays.' })
        return true
      case '/memory': {
        const list = agent?.memory.notes() ?? []
        push({ kind: 'notice', tone: 'info', text: list.length ? list.map((n) => `${n.date}  ${n.text}`).join('\n') + `\n\n${agent?.memory.file}` : 'Nothing saved for this project yet. Try /init.' })
        return true
      }
      case '/rules':
        push({
          kind: 'notice',
          tone: 'info',
          text: `${info.rules} guardrail rules check every shell command, unpacked (bash -c, eval, $(…), chains).\nCommits are scanned for secrets first.\n${agent?.allowedRules.length ? `Allowed for good in this project: ${agent.allowedRules.join(', ')}` : 'Nothing allowed for good in this project.'}`,
        })
        return true
      case '/model':
        setSetup(true)
        return true
      case '/init':
        void send(INIT_PROMPT)
        return true
      default:
        if (name.startsWith('/')) {
          push({ kind: 'notice', tone: 'warn', text: `Unknown command ${name}. /help lists them.` })
          return true
        }
        return false
    }
  }

  useEffect(() => {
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

  useInput((ch, key) => {
    if (setup && !(key.ctrl && ch === 'c')) return
    if (key.ctrl && ch === 'c') {
      if (busy && agent) return agent.interrupt()
      if (ctrlC) return exit()
      setCtrlC(true)
      setTimeout(() => setCtrlC(false), 1500)
      return
    }
    if (approval) {
      const answer = ch === 'y' ? 'once' : ch === 'a' ? 'always' : ch === 'n' || key.escape ? 'no' : null
      if (answer) {
        approval.resolve(answer)
        setApproval(null)
      }
      return
    }
    if (key.escape) {
      if (busy) agent?.interrupt()
      return
    }
    if (key.tab && key.shift && agent) {
      agent.mode = MODES[(MODES.indexOf(agent.mode) + 1) % MODES.length]
      setMode(agent.mode)
      return
    }
    if (busy) return
    if (key.return) {
      const line = input.trim()
      setInput('')
      if (line && !command(line)) void send(line)
      return
    }
    if (key.backspace || key.delete) return setInput((s) => s.slice(0, -1))
    if (ch && !key.ctrl && !key.meta) setInput((s) => s + ch.replace(/\r?\n/g, ' '))
  })

  return (
    <Box flexDirection="column">
      <Static items={items}>
        {(item) => (
          <Box key={item.id} paddingX={1} flexDirection="column">
            <ItemView item={item} info={info} width={width} />
          </Box>
        )}
      </Static>
      <Box paddingX={1} flexDirection="column">
        {live ? (
          <Box marginTop={1} width={width}>
            <Text color={C.text}>{live}</Text>
          </Box>
        ) : null}
        {running ? (
          <Text>
            <Text color={C.gold}>{SPIN[tick % SPIN.length]} </Text>
            <Text color={C.muted}>{running.verb.padEnd(11)}</Text>
            <Text color={C.text}>{running.target}</Text>
          </Text>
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
        <Box marginTop={1}>
          <TitledBox color={approval || setup ? C.faint : C.gold} width={width}>
            <Text>
              <Text color={C.goldBright}>{'› '}</Text>
              <Text color={C.strong}>{input}</Text>
              {!busy && !approval && !setup ? <Text color={C.gold}>▌</Text> : null}
              {!input && !busy && !setup ? <Text color={C.faint}>{' Ask for a change, or /help'}</Text> : null}
            </Text>
          </TitledBox>
        </Box>
        <Box width={width} justifyContent="space-between" paddingX={1}>
          <Text>
            <Text color={ctrlC ? C.warningText : C.muted}>{ctrlC ? 'Press Ctrl+C again to quit' : MODE_LABEL[mode]}</Text>
            {ctrlC ? null : <Text color={C.faint}> · ⇧Tab change</Text>}
          </Text>
          <Text color={C.faint}>{model.name ? `${model.name} · ${tokens(agent?.context ?? 0)} context · ${tokens((agent?.usage.input ?? 0) + (agent?.usage.output ?? 0))} tokens` : 'no model'}</Text>
        </Box>
      </Box>
    </Box>
  )
}

function ItemView({ item, info, width }: { item: Item; info: StartInfo; width: number }) {
  switch (item.kind) {
    case 'start':
      return (
        <Box flexDirection="column">
          <StartBox info={info} width={width} />
          <Box marginTop={1} paddingLeft={1}>
            {[
              ['/init', ' learn this project    '],
              ['/memory', ' what it knows    '],
              ['/rules', ' guardrails    '],
              ['/help', ' all commands'],
            ].map(([k, v]) => (
              <Text key={k}>
                <Text color={C.gold}>{k}</Text>
                <Text color={C.faint}>{v}</Text>
              </Text>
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
          <Text color={C.text}>{item.text}</Text>
        </Box>
      )
    case 'tool':
      return (
        <Box flexDirection="column">
          <Text wrap="truncate-end">
            <Text color={C.gold}>● </Text>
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
            <Text color={C.success}>✓ </Text>
            <Text color={C.strong}>Done</Text>
            <Text color={C.faint}>{`  ${item.seconds >= 60 ? `${Math.floor(item.seconds / 60)}m ${Math.round(item.seconds % 60)}s` : `${item.seconds.toFixed(1)}s`} · ${tokens(item.tokens)} tokens`}</Text>
          </Text>
        </Box>
      )
  }
}
