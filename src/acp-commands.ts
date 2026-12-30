// The built-in slash commands for apps that drive the agent over ACP. Their answers are Markdown, because an app draws
// them as part of the conversation. What an app has its own controls for is not offered here: model, mode, settings,
// earlier conversations, a new conversation, API keys.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { Agent } from './agent.js'
import { COMMANDS, COMMIT_PROMPT, INIT_PROMPT, REVIEW_PROMPT, type CommandInfo } from './commands.js'
import { contextBar } from './context.js'
import { conversationMarkdown } from './export.js'
import { commandMatches } from './settings.js'

const OFFERED = ['/review', '/commit', '/undo', '/diff', '/compact', '/context', '/cost', '/init', '/memory', '/forget', '/allow', '/deny', '/rules', '/skills', '/mcp', '/export']

export const chatCommands = (): CommandInfo[] => OFFERED.map((name) => COMMANDS.find((c) => c.name === name)!)

// prompt: a task for the agent · text: the answer is already here
export type CommandResult = { prompt: string } | { text: string }

const tokens = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))
const cell = (s: string): string => s.replace(/\s+/g, ' ').replaceAll('|', '\\|').trim()
const table = (head: string[], rows: string[][]): string => [`| ${head.join(' | ')} |`, `|${head.map(() => ' --- ').join('|')}|`, ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`)].join('\n')
const code = (s: string): string => `\`${s.replaceAll('`', "'")}\``

const git = (cwd: string, args: string[]): Promise<string> =>
  new Promise((resolve) => execFile('git', args, { cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, out) => resolve(err ? '' : out)))

// line: the whole message, e.g. "/forget 3". null = not one of these commands
export async function runChatCommand(agent: Agent, line: string, title = ''): Promise<CommandResult | null> {
  const name = line.split(/\s+/, 1)[0]
  const arg = line.slice(name.length).trim()
  if (!OFFERED.includes(name)) return null
  switch (name) {
    case '/review':
      return { prompt: REVIEW_PROMPT + (arg ? ` Pay special attention to: ${arg}` : '') }
    case '/commit':
      return { prompt: COMMIT_PROMPT + (arg ? ` Use this as the message: ${arg}` : '') }
    case '/init':
      return { prompt: INIT_PROMPT }
    case '/undo': {
      const r = agent.undo()
      if (!r) return { text: 'Nothing to undo: the agent has not changed any files yet.' }
      return { text: ['**Undone.**', '', ...r.restored.map((f) => `- restored ${code(f)}`), ...r.removed.map((f) => `- removed ${code(f)}`)].join('\n') }
    }
    case '/diff': {
      const [stat, fresh] = await Promise.all([git(agent.cwd, ['diff', 'HEAD', '--numstat']), git(agent.cwd, ['ls-files', '--others', '--exclude-standard'])])
      const rows = [
        ...stat.split('\n').filter(Boolean).map((l) => l.split('\t')).map(([add, del, ...file]) => [code(file.join('\t')), add === '-' ? 'binary' : `+${add}`, del === '-' ? '' : `−${del}`]),
        ...fresh.split('\n').filter(Boolean).map((f) => [code(f), 'new', '']),
      ]
      if (!rows.length) return { text: 'No changes in the working tree.' }
      const shown = rows.slice(0, 60)
      return { text: table(['File', 'Added', 'Removed'], shown) + (rows.length > shown.length ? `\n\n… and ${rows.length - shown.length} more files.` : '') }
    }
    case '/compact': {
      if (agent.messages.length < 2) return { text: 'Nothing to compact yet.' }
      const summary = await agent.compact()
      return { text: `**Conversation compacted.** It continues from this summary:\n\n${summary}` }
    }
    case '/context': {
      const est = (s: string): number => Math.round(s.length / 4)
      const parts: [string, number][] = [
        ['Instructions and memory', est(agent.systemPrompt())],
        ['Tools (incl. MCP)', est(JSON.stringify(agent.mcp?.tools() ?? [])) + 1500],
        ['Conversation', est(JSON.stringify(agent.messages))],
      ]
      const size = agent.contextWindow
      const used = agent.context || parts.reduce((sum, [, n]) => sum + n, 0)
      const share = (n: number): string => (size ? `${((n / size) * 100).toFixed(1)} %` : '')
      return {
        text: [
          size ? `**${contextBar(used, size).percent} %** of ${tokens(size)} tokens used` : `**${tokens(used)} tokens** used. The context window of ${agent.provider.model} is not known, set it in \`/config\` in the terminal.`,
          '',
          table(['Part', 'Tokens', 'Share'], parts.map(([label, n]) => [label, `≈ ${tokens(n)}`, share(n)])),
          '',
          size ? 'Above 85 % the conversation is summarized by itself, or now with `/compact`.' : '',
        ].join('\n').trim(),
      }
    }
    case '/cost': {
      const u = agent.usage
      return { text: table(['This session', 'Tokens'], [['Input', tokens(u.input)], ['Output', tokens(u.output)], ['Last request', tokens(agent.context)]]) + `\n\n${agent.provider.model} via ${agent.provider.label}` }
    }
    case '/memory': {
      const list = agent.memory.notes()
      return { text: list.length ? `${table(['No.', 'Saved', 'Note'], list.map((n, i) => [String(i + 1), n.date, n.text]))}\n\nRemove one with \`/forget 1\`.` : 'Nothing saved for this project yet. `/init` looks around and saves what matters.' }
    }
    case '/forget': {
      const n = Number(arg)
      const gone = Number.isInteger(n) && n > 0 ? agent.memory.remove(n) : null
      return { text: gone ? `Forgot: ${gone}` : 'Give the number from `/memory`, e.g. `/forget 3`.' }
    }
    case '/allow':
    case '/deny': {
      const key = name === '/allow' ? 'allow' : 'deny'
      if (!arg) return { text: `Give a command, e.g. \`${name} npm test\`.` }
      agent.settings.addTo('project', key, arg)
      const loses = key === 'allow' && agent.settings.get().deny.some((p) => commandMatches(p, arg))
      return { text: `${key === 'allow' ? 'Runs without asking' : 'Always refused'} from now on in this project: ${code(arg)}${loses ? '. But a deny entry still wins.' : ''}` }
    }
    case '/rules':
      return {
        text: [
          `**${agent.ruleCount} guardrail rules** check every shell command, unpacked first (\`bash -c\`, \`eval\`, \`$(…)\`, chains).`,
          '',
          '- Reading credentials, uploading files, writing git hooks or shell startup files always ask, in every mode',
          '- Commits are scanned for secrets before they run',
          agent.allowedRules.length ? `- Allowed for good in this project: ${agent.allowedRules.join(', ')}` : '- Nothing is allowed for good in this project',
        ].join('\n'),
      }
    case '/skills': {
      const list = agent.skills()
      return { text: list.length ? table(['Skill', 'From', 'What for'], list.map((s) => [code(s.name), s.source, s.description.slice(0, 160)])) : 'No skills found. Put a folder with a `SKILL.md` into `.opencognit/skills`.' }
    }
    case '/mcp': {
      const servers = [...(agent.mcp?.servers.values() ?? [])]
      return { text: servers.length ? table(['Server', 'State', 'Tools'], servers.map((s) => [code(s.name), s.error ? `${s.status}: ${s.error.slice(0, 120)}` : s.status, s.status === 'ready' ? String(s.tools.length) : ''])) : 'No MCP servers configured. Add them to `.mcp.json` in the project.' }
    }
    case '/export': {
      if (!agent.messages.length) return { text: 'Nothing to export yet.' }
      const file = path.resolve(agent.cwd, arg || `opencognit-${new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-')}.md`)
      // over ACP nobody has been asked: never outside the project, never over a file that is there
      const rel = path.relative(agent.root, file)
      if (rel.startsWith('..') || path.isAbsolute(rel)) return { text: 'Only files inside the project can be written here.' }
      try {
        fs.writeFileSync(file, conversationMarkdown(agent.messages, { title, model: agent.provider.model, cwd: agent.cwd, date: new Date() }), { flag: 'wx' })
      } catch (err) {
        return { text: (err as NodeJS.ErrnoException).code === 'EEXIST' ? `${code(rel)} exists already, choose another name.` : `Could not write ${code(rel)}: ${(err as Error).message}` }
      }
      return { text: `Saved to ${code(rel)}` }
    }
  }
  return null
}
