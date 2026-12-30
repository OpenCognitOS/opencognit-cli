import fs from 'node:fs'
import { logUsage } from './usage-log.js'
import os from 'node:os'
import path from 'node:path'
import { type Config, saveConfig } from './config.js'
import { commandMatches, patternFor, type SettingsStore } from './settings.js'
import { commitSecrets } from './guard/commit-secrets.js'
import { expandCommand, withoutHeredocs } from './guard/command-expand.js'
import { compileGuardrails, DEFAULT_GUARDRAILS, evaluateLine, localizeGuardrail, type CompiledRule, type GuardrailRule } from './guard/guardrails.js'
import { judgeCommand } from './guard/judge.js'
import { classifyPath, protectedCommand, type ProtectedKind } from './guard/protected-targets.js'
import { PROTECTED_RULE_LIST, PROTECTED_RULES_EN } from './guard/protected-rules.js'
import { isSecretPath, secretCommand } from './guard/secret-guard.js'
import { secretKindLabel, type SecretFinding } from './guard/secret-scan.js'
import { gitBranch, type Memory } from './memory.js'
import type { ImagePart, Message, Provider, ToolCall, ToolResult, Turn, Usage } from './providers/types.js'
import { editDiff, rel, toolByName, TOOLS, type DiffLine, type Todo, type Tool, type ToolOutcome } from './tools.js'
import type { McpHub } from './mcp.js'
import { findSkills, loadSkill, type Skill } from './skills.js'

export type Mode = 'ask' | 'edits' | 'auto' | 'plan'
export const MODES: Mode[] = ['ask', 'edits', 'auto', 'plan']
export const MODE_LABEL: Record<Mode, string> = { ask: 'asks before edits', edits: 'edits allowed', auto: 'runs without asking', plan: 'plans first, changes nothing' }

// Put in front of the user's message while plan mode is on. A note in the message, not in the
// system prompt, so switching the mode keeps the prompt cache.
export const PLAN_NOTE =
  '[Plan mode: read and search as much as you need, but do not edit files or run commands. When you have a plan, present it with exit_plan_mode.]'
export const withoutPlanNote = (text: string): string => (text.startsWith(PLAN_NOTE) ? text.slice(PLAN_NOTE.length).trimStart() : text)
// short names for clients that list the modes (ACP)
export const MODE_NAME: Record<Mode, string> = { ask: 'Ask', edits: 'Edits', auto: 'Auto', plan: 'Plan' }

export type Answer = 'once' | 'always' | 'no'

export interface UnpackedCommand {
  command: string
  verdict: 'blocked' | 'approval' | 'allowed'
  rule?: string
}

export interface ApprovalRequest {
  // tool call this approval is for, and its arguments
  id: string
  tool: string
  input: Record<string, unknown>
  kind: 'edit' | 'bash' | 'guard' | 'mcp' | 'plan' | 'web'
  verb: string
  target: string
  command?: string
  rule?: GuardrailRule
  unpacked?: UnpackedCommand[]
  preview?: DiffLine[]
  // what "always" will allow from now on (shell commands)
  allowPatterns?: string[]
  // the plan to approve (kind 'plan'); "once" starts asking before edits, "always" with edits allowed
  plan?: string
}

export type AgentEvent =
  | { type: 'text'; delta: string }
  | { type: 'text-end' }
  | { type: 'tool'; id: string; verb: string; target: string; tool: string; input: Record<string, unknown> }
  | { type: 'tool-done'; id: string; outcome: ToolOutcome }
  | { type: 'blocked'; id: string; verb: string; target: string; reason: string; detail?: string[]; tool: string; input: Record<string, unknown> }
  | { type: 'notice'; tone: 'info' | 'warn' | 'error'; text: string }
  | { type: 'todos'; todos: Todo[] }
  | { type: 'mode'; mode: Mode }

export interface AgentHooks {
  onEvent: (e: AgentEvent) => void
  ask: (req: ApprovalRequest) => Promise<Answer>
}

const TASK_SPEC = {
  name: 'task',
  description:
    'Hand a research task to a helper with its own context: it reads files, searches and fetches web pages (no edits, no commands) and returns its findings. Use it for broad searches across many files or long docs, so they do not fill this conversation. Give it everything it needs to know in the prompt.',
  parameters: {
    type: 'object',
    properties: {
      description: { type: 'string', description: 'three to five words, shown to the user' },
      prompt: { type: 'string', description: 'the task, with all context the helper needs' },
    },
    required: ['description', 'prompt'],
  },
}

const ENGLISH_RULES = DEFAULT_GUARDRAILS.map((r) => localizeGuardrail(r, 'en'))

export class Agent {
  messages: Message[] = []
  usage: Usage = { input: 0, output: 0 }
  // input tokens of the last request: how full the context is
  context = 0
  mode: Mode = 'ask'
  // the model's todo list for the current work (todo_write)
  todos: Todo[] = []
  // hosts web_fetch may read without asking, for this session
  allowedHosts = new Set<string>()
  // started by the task tool: read-only, reports back to the agent that started it
  subagent = false
  // tokens the model can hold (null = unknown); above 85 % the conversation is summarized first
  contextWindow: number | null = null
  mcp: McpHub | null = null
  private controller: AbortController | null = null
  // file contents before the agent changed them, one frame per prompt (for /undo)
  private checkpoints: Map<string, string | null>[] = []
  // extra instructions from the app or --append-system-prompt-file
  extraInstructions = ''

  constructor(
    readonly provider: Provider,
    readonly cwd: string,
    readonly root: string,
    readonly memory: Memory,
    readonly config: Config,
    readonly settings: SettingsStore,
  ) {
    this.mode = settings.get().defaultMode
  }

  // active guardrail rules: all built-in ones minus those switched off in the settings
  private get rules(): CompiledRule[] {
    const s = this.settings.get()
    if (!s.guardrails) return []
    return compileGuardrails(ENGLISH_RULES.filter((r) => !s.disabledRules.includes(r.id))).compiled
  }

  get ruleCount(): number {
    const s = this.settings.get()
    return s.guardrails ? this.rules.length + PROTECTED_RULE_LIST.filter((r) => !s.disabledRules.includes(r.id)).length : 0
  }

  // Extra protections (credentials, git hooks, shell startup files …): the rule to ask with, or null when
  // guardrails are off, the rule is switched off or allowed for good in this project
  private protection(kind: ProtectedKind | null): GuardrailRule | null {
    if (!kind) return null
    const s = this.settings.get()
    const rule = PROTECTED_RULES_EN[kind]
    if (!s.guardrails || s.disabledRules.includes(rule.id) || this.allowedRules.includes(rule.id)) return null
    return rule
  }

  skills(): Skill[] {
    return this.settings.get().skills ? findSkills(this.root) : []
  }

  // tools offered to the model: built-in (remember only with memory on), use_skill, MCP tools
  private toolSpecs(skills: Skill[]): Tool['spec'][] {
    // a sub-agent only reads: files, search, the web
    if (this.subagent) return TOOLS.filter((t) => t.kind === 'read' || t.kind === 'web').map((t) => t.spec)
    const memory = this.settings.get().memory
    const specs = TOOLS.filter((t) => memory || t.kind !== 'memory').map((t) => t.spec)
    specs.push(TASK_SPEC)
    if (skills.length)
      specs.push({
        name: 'use_skill',
        description: 'Load the full instructions of one of the skills listed in the system prompt. Do this before working on a task the skill covers.',
        parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
      })
    for (const t of this.mcp?.tools() ?? []) specs.push({ name: t.fullName, description: `[${t.server}] ${t.description}`, parameters: t.schema })
    return specs
  }

  get allowedRules(): string[] {
    return this.config.allowedRules?.[this.root] ?? []
  }

  get running(): boolean {
    return this.controller !== null
  }

  interrupt(): void {
    this.controller?.abort()
  }

  systemPrompt(): string {
    const set = this.settings.get()
    const notes = set.memory ? this.memory.notes() : []
    const branch = gitBranch(this.cwd)
    return [
      this.subagent
        ? 'You are a research helper of OpenCognit, a coding agent. You can read files, search and fetch web pages, but not change anything. Do the research you are given, then answer with what you found: concrete, with file paths and line numbers, no filler. Your answer goes to the agent, not to the user.'
        : 'You are OpenCognit, a coding agent working in the user’s terminal, in their project.',
      `Working folder: ${this.cwd}${branch ? ` (git branch ${branch})` : ''}. OS: ${os.platform()}. Date: ${new Date().toISOString().slice(0, 10)}.`,
      '',
      'How you work:',
      '- Look before you change: read files and search before editing. Make the smallest change that does the job.',
      '- Use edit_file for changes and write_file only for new files. Run tests or builds when the project has them.',
      '- Every edit and shell command may need the user’s approval. If one is refused or blocked, do not try another way around it: say what you wanted and why.',
      '- Never put secrets into files that get committed.',
      '- For work with several steps, keep a todo list with todo_write and update it as you go.',
      '- A message that starts with [Plan mode: …] means: research and plan only, then present the plan with exit_plan_mode.',
      ...(set.memory ? ['- When you learn a lasting fact about this project (a convention, a decision, where something lives), save it with remember. Keep notes short.'] : []),
      '- Answer briefly and plainly. Say what you changed and what is left, without filler.',
      ...(set.projectInstructions ? projectInstructions(this.root) : []),
      ...skillLines(this.skills()),
      ...(notes.length ? ['', 'What you remember about this project:', ...notes.slice(-200).map((n) => `- ${n.text}`)] : []),
      ...(this.extraInstructions.trim() ? ['', this.extraInstructions.trim()] : []),
    ].join('\n')
  }

  async run(prompt: string, hooks: AgentHooks, images: ImagePart[] = []): Promise<void> {
    this.controller = new AbortController()
    const signal = this.controller.signal
    this.checkpoints.push(new Map())
    // nearly full: summarize first, so the answer does not hit the limit halfway
    if (this.contextWindow && this.context > this.contextWindow * 0.85 && this.messages.length > 2) {
      hooks.onEvent({ type: 'notice', tone: 'info', text: `Context ${Math.round((this.context / this.contextWindow) * 100)} % full, summarizing the conversation first …` })
      try {
        await this.compact()
      } catch (err) {
        hooks.onEvent({ type: 'notice', tone: 'warn', text: `Could not summarize: ${errorText(err)}` })
      }
    }
    this.messages.push({ role: 'user', content: this.mode === 'plan' ? `${PLAN_NOTE}\n\n${prompt}` : prompt, ...(images.length ? { images } : {}) })
    try {
      for (let step = 0; step < 80; step++) {
        const turn = await this.sendWithRetry(signal, hooks)
        hooks.onEvent({ type: 'text-end' })
        this.messages.push({ role: 'assistant', text: turn.text, toolCalls: turn.toolCalls, raw: turn.raw })
        this.usage.input += turn.usage.input
        this.usage.output += turn.usage.output
        logUsage({ cwd: this.root, provider: this.provider.label, model: this.provider.model, usage: turn.usage })
        this.context = turn.usage.input + turn.usage.output
        if (turn.stop === 'refusal') hooks.onEvent({ type: 'notice', tone: 'warn', text: 'The model declined this request.' })
        if (turn.stop === 'length') hooks.onEvent({ type: 'notice', tone: 'warn', text: 'The answer hit the length limit and was cut off.' })
        if (!turn.toolCalls.length) break
        const results: ToolResult[] = []
        for (const call of turn.toolCalls) {
          results.push(signal.aborted ? { id: call.id, name: call.name, content: 'Interrupted by the user.', isError: true } : await this.handle(call, hooks, signal))
        }
        this.messages.push({ role: 'tool', results })
        if (signal.aborted) break
      }
    } catch (err) {
      hooks.onEvent({ type: 'text-end' })
      if (signal.aborted) hooks.onEvent({ type: 'notice', tone: 'info', text: 'Interrupted.' })
      else hooks.onEvent({ type: 'notice', tone: 'error', text: errorText(err) })
      // keep the conversation valid: drop a dangling assistant turn with unanswered tool calls
      const last = this.messages.at(-1)
      if (last?.role === 'assistant' && last.toolCalls.length) this.messages.pop()
    } finally {
      this.controller = null
    }
  }

  private async handle(call: ToolCall, hooks: AgentHooks, signal: AbortSignal): Promise<ToolResult> {
    const tool = toolByName(call.name)
    const result = (content: string, isError = false): ToolResult => ({ id: call.id, name: call.name, content, isError })
    if (call.name === 'use_skill') return this.useSkill(call, hooks)
    if (call.name === 'task' && !this.subagent) return this.runTask(call, hooks, signal)
    if (call.name.startsWith('mcp__')) return this.useMcp(call, hooks, signal)
    if (!tool) return result(`Unknown tool ${call.name}.`, true)
    if ('_invalid' in call.input) return result('The tool arguments were not valid JSON.', true)
    if (this.subagent && tool.kind !== 'read' && tool.kind !== 'web') return result('As a research helper you can only read, search and fetch pages.', true)
    if (tool.kind === 'plan') return this.exitPlan(call, hooks)
    if (this.mode === 'plan' && (tool.kind === 'edit' || tool.kind === 'bash'))
      return result('Plan mode is on: you can read and search, but not edit files or run commands. Finish the plan and present it with exit_plan_mode.', true)
    const [verb, rawTarget] = tool.describe(call.input)
    const target = tool.kind === 'edit' || tool.kind === 'read' ? rel(this.cwd, path.resolve(this.cwd, rawTarget)) : rawTarget

    // decide whether it may run
    if (tool.kind === 'bash') {
      const command = String(call.input.command ?? '')
      const set = this.settings.get()
      const rules = this.rules
      const verdict = judgeCommand(command, rules, this.allowedRules)
      const unpacked = this.unpack(command)
      const parts = unpacked.map((u) => u.command)
      const denied = set.deny.find((p) => parts.some((c) => commandMatches(p, c)))
      if (denied) {
        const reason = `Blocked by your settings (deny “${denied}”).`
        hooks.onEvent({ type: 'blocked', id: call.id, verb, target, reason, tool: call.name, input: call.input })
        return result(`${reason} Do not try to work around it; tell the user what you wanted to do.`, true)
      }
      if (verdict.blocked) {
        const reason = `Blocked by the guardrail “${verdict.blocked.rule.name}”: ${verdict.blocked.rule.message}`
        hooks.onEvent({ type: 'blocked', id: call.id, verb, target, reason, tool: call.name, input: call.input })
        return result(`${reason} Do not try to work around it; tell the user what you wanted to do.`, true)
      }
      const hit = protectedCommand(command, this.cwd, os.homedir()) ?? secretCommand(command, this.cwd, os.homedir())
      const extra = this.protection(hit?.kind ?? null)
      const findings = set.secretScan ? await commitSecrets(this.cwd, command) : []
      if (findings.length) {
        const detail = findings.slice(0, 6).map((f) => `${f.file}  ${secretKindLabel(f.kind, 'en')}${f.excerpt !== f.file ? `  ${f.excerpt}` : ''}`)
        hooks.onEvent({ type: 'blocked', id: call.id, verb, target, reason: 'Secret scan stopped the commit.', detail, tool: call.name, input: call.input })
        return result(`Commit stopped by the secret scan. Found:\n${detail.join('\n')}\nRemove the secret from the commit (and add the file to .gitignore if it should never be committed), then commit again.`, true)
      }
      const askRule = verdict.approval?.rule ?? extra
      if (askRule) {
        const answer = await hooks.ask({ id: call.id, tool: call.name, input: call.input, kind: 'guard', verb, target, command, rule: askRule, unpacked })
        if (answer === 'no') return this.refused(call, hooks, verb, target)
        if (answer === 'always') this.allowRule(askRule.id)
      } else if (this.mode !== 'auto' && !parts.every((c) => set.allow.some((p) => commandMatches(p, c)))) {
        const allowPatterns = [...new Set(parts.filter((c) => !set.allow.some((p) => commandMatches(p, c))).map(patternFor))]
        const answer = await hooks.ask({ id: call.id, tool: call.name, input: call.input, kind: 'bash', verb, target, command, unpacked: unpacked.length > 1 ? unpacked : undefined, allowPatterns })
        if (answer === 'no') return this.refused(call, hooks, verb, target)
        // "always": these commands run without asking from now on, in this project
        if (answer === 'always') for (const p of allowPatterns) this.settings.addTo('project', 'allow', p)
      }
    } else if (tool.kind === 'edit') {
      // git hooks, shell startup files, credential folders …: ask in every mode
      const rule = this.protection(classifyPath(String(call.input.path ?? ''), this.cwd, os.homedir()))
      if (rule) {
        const answer = await hooks.ask({ id: call.id, tool: call.name, input: call.input, kind: 'guard', verb, target, rule, preview: this.preview(call) })
        if (answer === 'no') return this.refused(call, hooks, verb, target)
        if (answer === 'always') this.allowRule(rule.id)
      } else if (this.mode === 'ask') {
        const answer = await hooks.ask({ id: call.id, tool: call.name, input: call.input, kind: 'edit', verb, target, preview: this.preview(call) })
        if (answer === 'no') return this.refused(call, hooks, verb, target)
        if (answer === 'always') this.mode = 'edits'
      }
    } else if (tool.kind === 'web') {
      // a fetched URL can carry data out: ask per host unless the session runs without asking
      let host = ''
      try {
        host = new URL(String(call.input.url ?? '')).host
      } catch {
        // the tool itself reports the bad URL
      }
      if (host && this.mode !== 'auto' && !this.allowedHosts.has(host)) {
        const answer = await hooks.ask({ id: call.id, tool: call.name, input: call.input, kind: 'web', verb, target })
        if (answer === 'no') return this.refused(call, hooks, verb, target)
        if (answer === 'always') this.allowedHosts.add(host)
      }
    } else if (tool.kind === 'read') {
      // reading keys and logins (SSH, cloud, password stores, other CLIs' logins, .env outside the project)
      const where = String(call.input.path ?? '')
      const rule = where && isSecretPath(where, this.cwd, os.homedir()) ? this.protection('secret-read') : null
      if (rule) {
        const answer = await hooks.ask({ id: call.id, tool: call.name, input: call.input, kind: 'guard', verb, target, rule })
        if (answer === 'no') return this.refused(call, hooks, verb, target)
        if (answer === 'always') this.allowRule(rule.id)
      }
    }

    if (tool.kind === 'edit') this.checkpoint(String(call.input.path ?? ''))
    hooks.onEvent({ type: 'tool', id: call.id, verb, target, tool: call.name, input: call.input })
    let outcome: ToolOutcome
    try {
      outcome = await tool.run(call.input, {
        cwd: this.cwd,
        signal,
        remember: (note) => this.memory.add(note),
        setTodos: (todos) => {
          this.todos = todos
          hooks.onEvent({ type: 'todos', todos })
        },
      })
    } catch (err) {
      outcome = { content: errorText(err), isError: true, note: 'failed' }
    }
    hooks.onEvent({ type: 'tool-done', id: call.id, outcome })
    return result(outcome.content, outcome.isError)
  }

  // A read-only helper with its own context: it researches and returns its findings, so long
  // searches do not fill this conversation. Its approvals (web hosts, secret files) go to the user.
  private async runTask(call: ToolCall, hooks: AgentHooks, signal: AbortSignal): Promise<ToolResult> {
    const description = String(call.input.description ?? 'Research').slice(0, 60)
    const prompt = String(call.input.prompt ?? '').trim()
    if (!prompt) return { id: call.id, name: call.name, content: 'The task needs a prompt.', isError: true }
    const child = new Agent(this.provider, this.cwd, this.root, this.memory, this.config, this.settings)
    child.subagent = true
    child.mode = this.mode === 'auto' ? 'auto' : 'ask'
    child.allowedHosts = this.allowedHosts
    child.contextWindow = this.contextWindow
    let steps = 0
    let failed = ''
    hooks.onEvent({ type: 'tool', id: call.id, verb: 'Agent', target: description, tool: call.name, input: call.input })
    const stop = (): void => child.interrupt()
    signal.addEventListener('abort', stop, { once: true })
    try {
      await child.run(prompt, {
        onEvent: (e) => {
          if (e.type === 'tool') {
            steps++
            hooks.onEvent({ type: 'tool', id: call.id, verb: 'Agent', target: `${description} · ${e.verb} ${e.target}`, tool: call.name, input: call.input })
          } else if (e.type === 'notice' && e.tone === 'error') failed = e.text
        },
        ask: (req) => hooks.ask(req),
      })
    } finally {
      signal.removeEventListener('abort', stop)
    }
    this.usage.input += child.usage.input
    this.usage.output += child.usage.output
    const last = child.messages.findLast((m) => m.role === 'assistant')
    const answer = last?.role === 'assistant' ? last.text.trim() : ''
    const isError = Boolean(failed) || !answer
    const outcome: ToolOutcome = {
      content: answer || `The helper stopped without an answer${failed ? `: ${failed}` : '.'}`,
      isError,
      note: `${steps} step${steps === 1 ? '' : 's'}`,
    }
    hooks.onEvent({ type: 'tool-done', id: call.id, outcome })
    return { id: call.id, name: call.name, content: outcome.content, isError }
  }

  // The plan is ready: the user approves it (and picks how edits run from now on) or wants changes
  private async exitPlan(call: ToolCall, hooks: AgentHooks): Promise<ToolResult> {
    const result = (content: string, isError = false): ToolResult => ({ id: call.id, name: call.name, content, isError })
    if (this.mode !== 'plan') return result('Plan mode is not on, go ahead with the work.')
    const plan = String(call.input.plan ?? '').trim()
    if (!plan) return result('The plan is empty. Write it out, then call exit_plan_mode again.', true)
    const answer = await hooks.ask({ id: call.id, tool: call.name, input: call.input, kind: 'plan', verb: 'Plan', target: 'ready', plan })
    if (answer === 'no') return result('The user wants to change the plan. Ask what to change, stay in plan mode and present the new plan with exit_plan_mode.')
    this.mode = answer === 'always' ? 'edits' : 'ask'
    hooks.onEvent({ type: 'mode', mode: this.mode })
    return result(`The user approved the plan. Plan mode is off (${MODE_LABEL[this.mode]}). Carry it out now${this.todos.length ? '' : ', with a todo list'}.`)
  }

  // Real providers drop connections, hit per-minute limits or return a tool call they cannot parse.
  // Those are worth a second try (twice at most) before the task fails.
  private async sendWithRetry(signal: AbortSignal, hooks: AgentHooks): Promise<Turn> {
    for (let attempt = 0; ; attempt++) {
      let streamed = false
      try {
        return await this.provider.send({
          system: this.systemPrompt(),
          messages: this.messages,
          tools: this.toolSpecs(this.skills()),
          signal,
          onText: (delta) => {
            streamed = true
            hooks.onEvent({ type: 'text', delta })
          },
        })
      } catch (err) {
        const kind = retryKind(err)
        if (signal.aborted || !kind || attempt >= 2) throw err
        if (streamed) hooks.onEvent({ type: 'text-end' })
        // a rejected tool call: tell the model what was wrong, so the next try can fix it
        if (kind === 'parse') {
          const why = (err instanceof Error ? err.message : String(err)).replace(/^\d{3}:?\s*/, '').slice(0, 300)
          this.messages.push({ role: 'user', content: `(Your last tool call was rejected by the provider: ${why}. Call the tool again with every required parameter, as valid JSON.)` })
        }
        const wait = kind === 'rate' ? 10_000 * (attempt + 1) : 2_000 * (attempt + 1)
        hooks.onEvent({
          type: 'notice',
          tone: 'info',
          text: kind === 'rate' ? `Rate limit, trying again in ${wait / 1000} s …` : kind === 'parse' ? 'The model sent a tool call that could not be read, asking again …' : 'Connection dropped, trying again …',
        })
        await new Promise((r) => setTimeout(r, wait))
        if (signal.aborted) throw err
      }
    }
  }

  private useSkill(call: ToolCall, hooks: AgentHooks): ToolResult {
    const name = String(call.input.name ?? '')
    const skill = this.skills().find((s) => s.name === name)
    hooks.onEvent({ type: 'tool', id: call.id, verb: 'Skill', target: name, tool: call.name, input: call.input })
    if (!skill) {
      const outcome = { content: `No skill named “${name}”. Available: ${this.skills().map((s) => s.name).join(', ') || 'none'}`, isError: true, note: 'not found' }
      hooks.onEvent({ type: 'tool-done', id: call.id, outcome })
      return { id: call.id, name: call.name, content: outcome.content, isError: true }
    }
    const content = loadSkill(skill)
    hooks.onEvent({ type: 'tool-done', id: call.id, outcome: { content, note: 'loaded' } })
    return { id: call.id, name: call.name, content }
  }

  private async useMcp(call: ToolCall, hooks: AgentHooks, signal: AbortSignal): Promise<ToolResult> {
    const tool = this.mcp?.find(call.name)
    const result = (content: string, isError = false): ToolResult => ({ id: call.id, name: call.name, content, isError })
    if (!tool) return result(`MCP tool ${call.name} is not available (server not connected).`, true)
    const verb = tool.server
    const target = tool.tool
    const set = this.settings.get()
    // the app's own tools (team, report …) and tools allowed in the settings run without asking
    const trusted = tool.server === 'opencognit' || set.allow.some((p) => p === tool.fullName || p === `mcp__${tool.server}`)
    if (this.mode !== 'auto' && !trusted) {
      const answer = await hooks.ask({ id: call.id, tool: call.name, input: call.input, kind: 'mcp', verb, target })
      if (answer === 'no') return this.refused(call, hooks, verb, target)
      if (answer === 'always') this.settings.addTo('project', 'allow', tool.fullName)
    }
    hooks.onEvent({ type: 'tool', id: call.id, verb, target, tool: call.name, input: call.input })
    let outcome: ToolOutcome
    try {
      const r = await this.mcp!.call(tool, call.input, signal)
      outcome = { content: r.text, isError: r.isError, note: r.isError ? 'failed' : `${r.text.split('\n').length} lines` }
    } catch (err) {
      outcome = { content: errorText(err), isError: true, note: 'failed' }
    }
    hooks.onEvent({ type: 'tool-done', id: call.id, outcome })
    return result(outcome.content, outcome.isError)
  }

  private checkpoint(file: string): void {
    const frame = this.checkpoints.at(-1)
    const full = path.resolve(this.cwd, file)
    if (!frame || frame.has(full)) return
    try {
      frame.set(full, fs.readFileSync(full, 'utf8'))
    } catch {
      frame.set(full, null)
    }
  }

  // Put back every file the agent changed in its last prompt that changed files
  undo(): { restored: string[]; removed: string[] } | null {
    while (this.checkpoints.length && !this.checkpoints.at(-1)!.size) this.checkpoints.pop()
    const frame = this.checkpoints.pop()
    if (!frame) return null
    const restored: string[] = []
    const removed: string[] = []
    for (const [file, before] of frame) {
      if (before === null) {
        fs.rmSync(file, { force: true })
        removed.push(rel(this.cwd, file))
      } else {
        fs.writeFileSync(file, before)
        restored.push(rel(this.cwd, file))
      }
    }
    this.messages.push({ role: 'user', content: `(The user undid your last changes: ${[...restored, ...removed].join(', ')} are back to how they were before.)` })
    this.messages.push({ role: 'assistant', text: 'Understood, those changes are undone.', toolCalls: [] })
    return { restored, removed }
  }

  // Another model goes on with the same conversation: also what it did so far, so /undo and /cost still know it
  takeOver(from: Agent): void {
    this.messages = from.messages
    this.mode = from.mode
    this.todos = from.todos
    this.usage = from.usage
    this.checkpoints = from.checkpoints
    this.allowedHosts = from.allowedHosts
  }

  get canUndo(): boolean {
    return this.checkpoints.some((f) => f.size > 0)
  }

  // Replace the conversation with a summary when the context gets full
  async compact(): Promise<string> {
    const turn = await this.provider.send({
      system: this.systemPrompt(),
      messages: [
        ...this.messages,
        {
          role: 'user',
          content:
            'Summarize our conversation so the work can continue from the summary alone: the goal, decisions made, files changed and why, commands that matter, and what is still open. Be concise. Do not call any tools.',
        },
      ],
      tools: this.toolSpecs(this.skills()),
      onText: () => {},
    })
    const summary = turn.text.trim()
    if (!summary) throw new Error('The model returned no summary.')
    this.messages = [
      { role: 'user', content: `Summary of our conversation so far:\n\n${summary}` },
      { role: 'assistant', text: 'Got it. I will continue from this summary.', toolCalls: [] },
    ]
    this.context = 0
    return summary
  }

  private refused(call: ToolCall, hooks: AgentHooks, verb: string, target: string): ToolResult {
    hooks.onEvent({ type: 'blocked', id: call.id, verb, target, reason: 'You said no.', tool: call.name, input: call.input })
    return { id: call.id, name: call.name, content: 'The user refused this. Do not retry it another way; ask what they want instead.', isError: true }
  }

  // Each part of a shell command as the guardrails see it
  private unpack(command: string): UnpackedCommand[] {
    const rules = this.rules
    const { commands } = expandCommand(withoutHeredocs(command))
    // the outer `bash -c "…"` adds nothing once its inner commands are listed
    const shown = commands.length > 1 ? commands.filter((c) => !/^(?:\S*\/)?(?:ba|z|da|k)?sh\s+-[a-z]*c\b/.test(c)) : commands
    return shown.map((c) => {
      const v = evaluateLine(c, rules, this.allowedRules)
      return v.blocked
        ? { command: c, verdict: 'blocked', rule: v.blocked.rule.name }
        : v.approval
          ? { command: c, verdict: 'approval', rule: v.approval.rule.name }
          : { command: c, verdict: 'allowed' }
    })
  }

  private preview(call: ToolCall): DiffLine[] | undefined {
    if (call.name !== 'edit_file') return undefined
    try {
      const before = fs.readFileSync(path.resolve(this.cwd, String(call.input.path)), 'utf8')
      const oldText = String(call.input.old_text ?? '')
      const at = before.indexOf(oldText)
      return oldText && at >= 0 ? editDiff(before, at, oldText, String(call.input.new_text ?? '')) : undefined
    } catch {
      return undefined
    }
  }

  private allowRule(id: string): void {
    const allowed = { ...this.config.allowedRules }
    allowed[this.root] = [...new Set([...(allowed[this.root] ?? []), id])]
    this.config.allowedRules = allowed
    saveConfig(this.config)
  }
}

function skillLines(skills: Skill[]): string[] {
  if (!skills.length) return []
  return [
    '',
    'Skills you can load with use_skill when a task matches (only the description is shown here):',
    ...skills.map((s) => `- ${s.name}: ${s.description || '(no description)'}`),
  ]
}

// The project's own instructions for agents (AGENTS.md, CLAUDE.md), like other CLIs read them
const INSTRUCTION_FILES = ['AGENTS.md', 'CLAUDE.md']
export function projectInstructions(root: string): string[] {
  const out: string[] = []
  for (const name of INSTRUCTION_FILES) {
    try {
      const text = fs.readFileSync(path.join(root, name), 'utf8').trim()
      if (text) out.push('', `Project instructions from ${name}:`, text.length > 20_000 ? text.slice(0, 20_000) + '\n…' : text)
    } catch {
      // not there
    }
  }
  return out
}

// Which provider errors are worth retrying
export function retryKind(err: unknown): 'rate' | 'net' | 'parse' | null {
  const status = (err as { status?: number }).status
  const message = err instanceof Error ? err.message : String(err)
  if (status === 429) return 'rate'
  if (status === 400 && /could not be parsed|tool_use_failed|failed_generation|invalid tool call|tool call validation failed|did not match schema/i.test(message)) return 'parse'
  if ((status !== undefined && status >= 500) || /connection error|ECONNRESET|socket hang up|terminated|fetch failed|ETIMEDOUT|network/i.test(message)) return 'net'
  return null
}

export function errorText(err: unknown): string {
  if (err instanceof Error) {
    const status = (err as { status?: number }).status
    if (status === 429) return `Rate limit reached: ${err.message}\nFree tiers have per-minute and daily limits. Wait a moment, or switch with /model.`
    if (status === 401 || status === 403) return `The provider refused the key (${status}). Enter a new one: /model, pick the provider, press k.`
    if (status === 402) return `The provider wants payment: this key has no credits or plan for the API (${err.message.replace(/^402:?\s*/, '').slice(0, 160)}). Add credits there, or switch with /model.`
    return status ? `${status}: ${err.message}` : err.message
  }
  return String(err)
}

export type { SecretFinding }
