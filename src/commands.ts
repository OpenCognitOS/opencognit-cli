// Slash commands, in the order the menu shows them
export interface CommandInfo {
  name: string
  args?: string
  description: string
}

export const COMMANDS: CommandInfo[] = [
  { name: '/help', description: 'commands and keys' },
  { name: '/init', description: 'look around and save what matters about this project' },
  { name: '/model', description: 'switch provider or model (k: new API key)' },
  { name: '/logout', args: '[provider]', description: 'forget the saved API key of a provider' },
  { name: '/config', description: 'settings: approvals, guardrails, memory, allowed commands' },
  { name: '/mode', args: '[ask|edits|auto]', description: 'how much it may do without asking' },
  { name: '/allow', args: '<command>', description: 'let a command run without asking in this project' },
  { name: '/deny', args: '<command>', description: 'always refuse a command in this project' },
  { name: '/resume', description: 'continue an earlier conversation in this project' },
  { name: '/undo', description: 'put back the files the agent changed in its last task' },
  { name: '/diff', description: 'what changed in the working tree' },
  { name: '/review', description: 'review the uncommitted changes for bugs' },
  { name: '/commit', description: 'write a commit message and commit (secret scan included)' },
  { name: '/compact', description: 'summarize the conversation to free up context' },
  { name: '/context', description: 'how full the context window is, and what fills it' },
  { name: '/skills', description: 'skills the agent can load (SKILL.md folders)' },
  { name: '/mcp', description: 'MCP servers and their tools' },
  { name: '/memory', description: 'what it remembers about this project' },
  { name: '/forget', args: '<number>', description: 'remove a note from memory' },
  { name: '/rules', description: 'guardrails and what you allowed' },
  { name: '/cost', description: 'tokens used in this session' },
  { name: '/clear', description: 'start a fresh conversation (memory stays)' },
  { name: '/exit', description: 'quit' },
]

export function matchCommands(input: string): CommandInfo[] {
  if (!input.startsWith('/') || input.includes(' ')) return []
  const q = input.slice(1).toLowerCase()
  const starts = COMMANDS.filter((c) => c.name.slice(1).startsWith(q))
  const contains = COMMANDS.filter((c) => !starts.includes(c) && (c.name.includes(q) || c.description.includes(q)))
  return [...starts, ...contains]
}
