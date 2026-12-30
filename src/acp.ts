// ACP server (Agent Client Protocol: JSON-RPC 2.0, one message per line over stdio).
// `opencognit --acp` lets apps like the OpenCognit desktop app or Zed drive this agent:
// they show the conversation, and every approval goes back to them as session/request_permission.
import readline from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import { MODE_LABEL, MODE_NAME, MODES, withoutPlanNote, type Agent, type AgentEvent, type Answer, type ApprovalRequest, type Mode } from './agent.js'
import { Sessions } from './sessions.js'
import type { McpServerConfig } from './mcp.js'
import type { ImagePart } from './providers/types.js'
import { chatCommands, runChatCommand } from './acp-commands.js'
import { expandCommand, findCommands } from './custom-commands.js'

export const ACP_PROTOCOL_VERSION = 1

type Json = Record<string, unknown>

export interface AcpOptions {
  input: Readable
  output: Writable
  version: string
  // a fresh agent for a working folder, optionally with a model ("provider/model")
  // servers: MCP servers the client hands over (ACP session/new and session/load)
  createAgent: (cwd: string, model?: string, servers?: Record<string, { config: McpServerConfig; source: string }>) => Agent | { error: string } | Promise<Agent | { error: string }>
  sessionsFor: (cwd: string) => Sessions
  // models for the app's picker ("provider/model" ids); without it only the current model is offered
  modelChoices?: (current?: string) => { id: string; name: string }[]
}

const TOOL_KIND: Record<string, string> = {
  read_file: 'read',
  list_files: 'search',
  search: 'search',
  edit_file: 'edit',
  write_file: 'edit',
  bash: 'execute',
  remember: 'other',
  web_fetch: 'fetch',
  todo_write: 'think',
  exit_plan_mode: 'think',
  task: 'think',
}

interface Open {
  agent: Agent
  // the "provider/model" spec this session was opened with, if any
  spec?: string
  sessions: Sessions
  meta: { id: string; started: string; title: string }
  // a command that works on the conversation itself (/compact) is running
  busy?: boolean
}

// The file change of an edit as ACP diff content
function diffContent(tool: string, input: Json): Json[] | undefined {
  const path = typeof input.path === 'string' ? input.path : ''
  if (tool === 'edit_file') return [{ type: 'diff', path, oldText: String(input.old_text ?? ''), newText: String(input.new_text ?? '') }]
  if (tool === 'write_file') return [{ type: 'diff', path, oldText: null, newText: String(input.content ?? '') }]
  return undefined
}

// Pictures the client sent with the prompt (promptCapabilities.image)
const promptImages = (blocks: unknown): ImagePart[] =>
  (Array.isArray(blocks) ? (blocks as Json[]) : [])
    .filter((b) => b.type === 'image' && typeof b.data === 'string' && typeof b.mimeType === 'string')
    .map((b) => ({ mediaType: String(b.mimeType), data: String(b.data) }))

const promptText = (blocks: unknown): string =>
  (Array.isArray(blocks) ? (blocks as Json[]) : [])
    .map((b) => {
      if (b.type === 'text') return String(b.text ?? '')
      if (b.type === 'resource') {
        const r = (b.resource ?? {}) as Json
        return typeof r.text === 'string' ? `\n<file uri="${String(r.uri ?? '')}">\n${r.text}\n</file>\n` : ''
      }
      if (b.type === 'resource_link') return ` ${String(b.uri ?? b.name ?? '')} `
      return ''
    })
    .join('')
    .trim()

export function runAcp(opts: AcpOptions): Promise<void> {
  const sessions = new Map<string, Open>()
  const pending = new Map<number, (result: unknown) => void>()
  let nextId = 1

  const send = (msg: Json): void => void opts.output.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
  const notify = (sessionId: string, update: Json): void => send({ method: 'session/update', params: { sessionId, update } })
  const request = (method: string, params: Json): Promise<unknown> =>
    new Promise((resolve) => {
      const id = nextId++
      pending.set(id, resolve)
      send({ id, method, params })
    })

  // ACP lists servers as [{ name, command, args, env: [{ name, value }] }] or { type: 'http', url, headers }
  const acpServers = (list: unknown): Record<string, { config: McpServerConfig; source: string }> => {
    const out: Record<string, { config: McpServerConfig; source: string }> = {}
    const pairs = (v: unknown): Record<string, string> =>
      Object.fromEntries((Array.isArray(v) ? (v as { name: string; value: string }[]) : []).map((x) => [String(x.name), String(x.value)]))
    for (const s of Array.isArray(list) ? (list as Json[]) : []) {
      const name = String(s.name ?? '')
      if (!name) continue
      out[name] = {
        source: 'app',
        config: typeof s.url === 'string' ? { url: s.url, headers: pairs(s.headers) } : { command: String(s.command ?? ''), args: (s.args as string[]) ?? [], env: pairs(s.env) },
      }
    }
    return out
  }

  const open = async (cwd: string, id: string, existing?: { started: string; title: string }, model?: string, servers?: unknown): Promise<Open | { error: string }> => {
    const agent = await opts.createAgent(cwd, model, acpServers(servers))
    if ('error' in agent) return agent
    return { agent, spec: model, sessions: opts.sessionsFor(cwd), meta: { id, started: existing?.started ?? new Date().toISOString(), title: existing?.title ?? '' } }
  }

  const models = (o: Open): Json => {
    const list = opts.modelChoices?.(o.spec) ?? []
    // current = the session's spec, else the entry whose model matches the running one
    const current = o.spec ?? list.find((m) => m.id.endsWith(`/${o.agent.provider.model}`))?.id
    if (!current || !list.some((m) => m.id === current)) {
      const own = { id: current ?? o.agent.provider.model, name: `${o.agent.provider.model} (${o.agent.provider.label})` }
      list.unshift(own)
    }
    return { currentModelId: current ?? o.agent.provider.model, availableModels: list.map((m) => ({ modelId: m.id, name: m.name })) }
  }

  const save = (o: Open): void => {
    try {
      o.sessions.save({ ...o.meta, updated: new Date().toISOString(), model: o.agent.provider.model, messages: o.agent.messages })
    } catch {
      // best effort
    }
  }

  // The plan as Markdown; "always" starts with edits allowed, "once" asks before each edit
  const askPlan = async (sessionId: string, req: ApprovalRequest): Promise<Answer> => {
    const content = [{ type: 'content', content: { type: 'text', text: req.plan ?? '' } }]
    notify(sessionId, { sessionUpdate: 'tool_call', toolCallId: req.id, title: 'Plan ready', kind: 'think', status: 'pending', rawInput: req.input, content })
    const result = (await request('session/request_permission', {
      sessionId,
      toolCall: { toolCallId: req.id, title: 'Plan ready', kind: 'think', status: 'pending', rawInput: req.input, content },
      options: [
        { optionId: 'allow_always', name: 'Start, edits allowed', kind: 'allow_always' },
        { optionId: 'allow_once', name: 'Start, ask before edits', kind: 'allow_once' },
        { optionId: 'reject_once', name: 'Keep planning', kind: 'reject_once' },
      ],
    })) as { outcome?: { outcome?: string; optionId?: string } } | undefined
    const chosen = result?.outcome?.outcome === 'selected' ? result.outcome.optionId : undefined
    const answer: Answer = chosen === 'allow_always' ? 'always' : chosen === 'allow_once' ? 'once' : 'no'
    notify(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: req.id, status: answer === 'no' ? 'failed' : 'completed' })
    return answer
  }

  // the slash commands, so the client can offer them: the user's own first; _meta.group tells them apart
  const announceCommands = (sessionId: string, o: Open): void => {
    const list = [...findCommands(o.agent.root).map((c) => ({ ...c, group: 'own' })), ...chatCommands().map((c) => ({ ...c, group: 'command' }))]
    notify(sessionId, {
      sessionUpdate: 'available_commands_update',
      availableCommands: list.map((c) => ({ name: c.name.slice(1), description: c.description, ...(c.args ? { input: { hint: c.args } } : {}), _meta: { group: c.group } })),
    })
  }

  const modes = (o: Open): Json => ({
    currentModeId: o.agent.mode,
    availableModes: MODES.map((m) => ({ id: m, name: MODE_NAME[m], description: MODE_LABEL[m] })),
  })

  // 0 = the size of the window is not known
  const tellContext = (sessionId: string, o: Open): void => {
    if (o.agent.context) notify(sessionId, { sessionUpdate: 'usage_update', used: o.agent.context, size: o.agent.contextWindow ?? 0 })
  }

  const prompt = async (sessionId: string, o: Open, text: string, images: ImagePart[] = []): Promise<Json> => {
    if (!o.meta.title) o.meta.title = text.slice(0, 80)
    const announced = new Set<string>()
    const inputs = new Map<string, { tool: string; input: Json }>()
    const titles = new Map<string, string>()
    const announce = (id: string, tool: string, input: Json, title: string, status: string): void => {
      announced.add(id)
      inputs.set(id, { tool, input })
      titles.set(id, title)
      const path = typeof input.path === 'string' ? input.path : undefined
      notify(sessionId, {
        sessionUpdate: 'tool_call',
        toolCallId: id,
        title,
        kind: TOOL_KIND[tool] ?? 'other',
        status,
        rawInput: input,
        ...(path ? { locations: [{ path }] } : {}),
      })
    }
    let failure = ''
    // text of a new step after tool calls starts a new paragraph instead of gluing on
    let wrote = false
    let paragraph = false
    const onEvent = (e: AgentEvent): void => {
      if (e.type === 'tool' || e.type === 'blocked') paragraph = wrote
      switch (e.type) {
        case 'text': {
          const text = paragraph ? `\n\n${e.delta}` : e.delta
          paragraph = false
          wrote = true
          return notify(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
        }
        case 'tool':
          inputs.set(e.id, { tool: e.tool, input: e.input })
          if (announced.has(e.id)) return notify(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: e.id, title: titles.get(e.id), rawInput: inputs.get(e.id)?.input, status: 'in_progress' })
          return announce(e.id, e.tool, e.input, `${e.verb} ${e.target}`, 'in_progress')
        case 'tool-done': {
          const call = inputs.get(e.id)
          const diff = call && !e.outcome.isError ? diffContent(call.tool, call.input) : undefined
          return notify(sessionId, {
            sessionUpdate: 'tool_call_update',
            toolCallId: e.id,
            title: titles.get(e.id), rawInput: inputs.get(e.id)?.input,
            status: e.outcome.isError ? 'failed' : 'completed',
            rawOutput: e.outcome.content,
            content: diff ?? [{ type: 'content', content: { type: 'text', text: e.outcome.content } }],
          })
        }
        case 'blocked':
          if (!announced.has(e.id)) announce(e.id, e.tool, e.input, `${e.verb} ${e.target}`, 'pending')
          return notify(sessionId, {
            sessionUpdate: 'tool_call_update',
            toolCallId: e.id,
            title: titles.get(e.id), rawInput: inputs.get(e.id)?.input,
            status: 'failed',
            rawOutput: [e.reason, ...(e.detail ?? [])].join('\n'),
            content: [{ type: 'content', content: { type: 'text', text: [e.reason, ...(e.detail ?? [])].join('\n') } }],
          })
        case 'todos':
          return notify(sessionId, {
            sessionUpdate: 'plan',
            entries: e.todos.map((t) => ({ content: t.content, priority: 'medium', status: t.status })),
          })
        case 'mode':
          return notify(sessionId, { sessionUpdate: 'current_mode_update', currentModeId: e.mode })
        case 'notice':
          if (e.tone === 'error') failure = e.text
          return notify(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `\n\n${e.text}\n` } })
        default:
          return
      }
    }
    // The client decides every approval; guardrail matches say why they ask
    const ask = async (req: ApprovalRequest): Promise<Answer> => {
      if (req.kind === 'plan') return askPlan(sessionId, req)
      const title = req.kind === 'guard' && req.rule ? `${req.verb} ${req.target} (guardrail: ${req.rule.name})` : `${req.verb} ${req.target}`
      announce(req.id, req.tool, req.input, title, 'pending')
      const diff = diffContent(req.tool, req.input)
      if (diff) notify(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: req.id, title, rawInput: req.input, content: diff })
      const result = (await request('session/request_permission', {
        sessionId,
        toolCall: { toolCallId: req.id, title, kind: TOOL_KIND[req.tool] ?? 'other', status: 'pending', rawInput: req.input, ...(diff ? { content: diff } : {}) },
        options: [
          { optionId: 'allow_once', name: 'Allow', kind: 'allow_once' },
          { optionId: 'allow_always', name: req.kind === 'guard' ? 'Always in this project' : 'Allow for this session', kind: 'allow_always' },
          { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' },
        ],
      })) as { outcome?: { outcome?: string; optionId?: string } } | undefined
      const chosen = result?.outcome?.outcome === 'selected' ? result.outcome.optionId : undefined
      return chosen === 'allow_always' ? 'always' : chosen === 'allow_once' ? 'once' : 'no'
    }
    let cancelled = false
    const onCancel = (): void => {
      cancelled = true
    }
    cancelHooks.set(sessionId, onCancel)
    try {
      await o.agent.run(text, { onEvent, ask }, images)
    } finally {
      cancelHooks.delete(sessionId)
      save(o)
    }
    tellContext(sessionId, o)
    if (failure && !cancelled) throw Object.assign(new Error(failure), { code: -32000 })
    return { stopReason: cancelled ? 'cancelled' : 'end_turn' }
  }

  const cancelHooks = new Map<string, () => void>()

  const handle = async (method: string, params: Json): Promise<unknown> => {
    switch (method) {
      case 'initialize':
        return {
          protocolVersion: ACP_PROTOCOL_VERSION,
          agentCapabilities: { loadSession: true, promptCapabilities: { image: true, audio: false, embeddedContext: true } },
          authMethods: [],
          agentInfo: { name: 'opencognit', title: 'OpenCognit', version: opts.version },
        }
      case 'authenticate':
        return {}
      case 'session/new': {
        const id = Sessions.newId()
        const o = await open(String(params.cwd ?? process.cwd()), id, undefined, undefined, params.mcpServers)
        if ('error' in o) throw Object.assign(new Error(o.error), { code: -32000 })
        sessions.set(id, o)
        // after the answer, so the client knows the session id
        setTimeout(() => announceCommands(id, o), 0)
        return { sessionId: id, models: models(o), modes: modes(o) }
      }
      case 'session/load': {
        const id = String(params.sessionId ?? '')
        const cwd = String(params.cwd ?? process.cwd())
        const stored = opts.sessionsFor(cwd).load(id)
        const o = await open(cwd, id, stored ?? undefined, undefined, params.mcpServers)
        if ('error' in o) throw Object.assign(new Error(o.error), { code: -32000 })
        if (stored) {
          o.agent.messages = stored.messages
          // play the history back so the client can show it
          for (const m of stored.messages) {
            if (m.role === 'user') notify(id, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: withoutPlanNote(m.content) } })
            else if (m.role === 'assistant' && m.text) notify(id, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: m.text } })
          }
        }
        sessions.set(id, o)
        setTimeout(() => announceCommands(id, o), 0)
        return { models: models(o), modes: modes(o) }
      }
      case 'session/prompt': {
        const id = String(params.sessionId ?? '')
        const o = sessions.get(id)
        if (!o) throw Object.assign(new Error(`Unknown session ${id}`), { code: -32602 })
        if (o.agent.running || o.busy) throw Object.assign(new Error('A prompt is already running in this session'), { code: -32000 })
        let text = promptText(params.prompt)
        const own = /^\/(\S+)/.exec(text) && findCommands(o.agent.root).find((c) => c.name === text.split(/\s+/)[0])
        if (own) text = expandCommand(own, text.slice(own.name.length).trim())
        else if (text.startsWith('/')) {
          o.busy = true
          try {
            const result = await runChatCommand(o.agent, text, o.meta.title)
            if (result && 'text' in result) {
              notify(id, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: result.text } })
              if (/^\/(undo|compact)\b/.test(text)) save(o)
              return { stopReason: 'end_turn' }
            }
            if (result) text = result.prompt
          } finally {
            o.busy = false
          }
        }
        return prompt(id, o, text, promptImages(params.prompt))
      }
      case 'session/set_model': {
        const id = String(params.sessionId ?? '')
        const o = sessions.get(id)
        if (!o) throw Object.assign(new Error(`Unknown session ${id}`), { code: -32602 })
        const next = await open(o.agent.cwd, id, o.meta, String(params.modelId ?? ''))
        if ('error' in next) throw Object.assign(new Error(next.error), { code: -32000 })
        next.agent.takeOver(o.agent)
        // keep the connected MCP servers (the app's among them)
        void next.agent.mcp?.close()
        next.agent.mcp = o.agent.mcp
        sessions.set(id, next)
        return {}
      }
      case 'session/set_mode': {
        const o = sessions.get(String(params.sessionId ?? ''))
        const mode = String(params.modeId ?? '') as Mode
        if (!o) throw Object.assign(new Error(`Unknown session ${String(params.sessionId)}`), { code: -32602 })
        if (!MODES.includes(mode)) throw Object.assign(new Error(`Unknown mode ${mode}`), { code: -32602 })
        o.agent.mode = mode
        return {}
      }
      case 'session/set_config_option':
        return {}
      default:
        throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 })
    }
  }

  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: opts.input })
    rl.on('line', (line) => {
      let msg: Json
      try {
        msg = JSON.parse(line) as Json
      } catch {
        return send({ id: null, error: { code: -32700, message: 'Parse error' } })
      }
      const id = msg.id as number | string | undefined
      const method = typeof msg.method === 'string' ? msg.method : undefined
      // answer to one of our requests (permission)
      if (!method && typeof id === 'number' && pending.has(id)) {
        const resolveIt = pending.get(id)!
        pending.delete(id)
        return resolveIt(msg.error ? undefined : msg.result)
      }
      if (!method) return
      const params = (msg.params ?? {}) as Json
      if (id === undefined) {
        // notifications
        if (method === 'session/cancel') {
          const sid = String(params.sessionId ?? '')
          cancelHooks.get(sid)?.()
          sessions.get(sid)?.agent.interrupt()
          // waiting approvals count as rejected
          for (const [pid, r] of pending) {
            pending.delete(pid)
            r({ outcome: { outcome: 'cancelled' } })
          }
        }
        return
      }
      handle(method, params).then(
        (result) => send({ id, result: result ?? {} }),
        (err: Error & { code?: number }) => send({ id, error: { code: err.code ?? -32000, message: err.message } }),
      )
    })
    rl.on('close', () => {
      for (const o of sessions.values()) o.agent.interrupt()
      resolve()
    })
  })
}
