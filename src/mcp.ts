import fs from 'node:fs'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { clip } from './tools.js'

// MCP servers: external tools (databases, GitHub, browsers …). Configured in the settings
// ("mcpServers", project or user), in Claude Code's project file .mcp.json, or handed over by an
// app over ACP. Each tool becomes mcp__<server>__<tool> for the model.
export interface McpServerConfig {
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
  disabled?: boolean
}

export interface McpTool {
  server: string
  tool: string
  fullName: string
  description: string
  schema: Record<string, unknown>
}

export interface McpServerState {
  name: string
  config: McpServerConfig
  status: 'connecting' | 'ready' | 'failed' | 'off'
  error?: string
  tools: McpTool[]
  source: string
}

const safe = (s: string): string => s.replace(/[^A-Za-z0-9_-]/g, '_')
export const mcpToolName = (server: string, tool: string): string => `mcp__${safe(server)}__${safe(tool)}`.slice(0, 64)

export function readMcpJson(root: string): Record<string, McpServerConfig> {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(root, '.mcp.json'), 'utf8')) as { mcpServers?: Record<string, McpServerConfig> }
    return j.mcpServers ?? {}
  } catch {
    return {}
  }
}

export class McpHub {
  readonly servers = new Map<string, McpServerState>()
  private clients = new Map<string, Client>()
  private listeners = new Set<() => void>()

  constructor(
    private readonly cwd: string,
    private readonly version: string,
  ) {}

  onChange(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }
  private changed(): void {
    for (const fn of this.listeners) fn()
  }

  // Connect every configured server in parallel; failures stay visible in /mcp, they never block
  async start(configs: Record<string, { config: McpServerConfig; source: string }>): Promise<void> {
    await Promise.all(Object.entries(configs).map(([name, { config, source }]) => this.connect(name, config, source)))
  }

  async connect(name: string, config: McpServerConfig, source = 'settings'): Promise<void> {
    const state: McpServerState = { name, config, status: config.disabled ? 'off' : 'connecting', tools: [], source }
    this.servers.set(name, state)
    this.changed()
    if (config.disabled) return
    try {
      const client = new Client({ name: 'opencognit', version: this.version })
      const transport = config.url
        ? new StreamableHTTPClientTransport(new URL(config.url), { requestInit: { headers: config.headers ?? {} } })
        : new StdioClientTransport({
            command: config.command ?? '',
            args: config.args ?? [],
            env: { ...getDefaultEnvironment(), ...config.env },
            cwd: this.cwd,
            stderr: 'ignore',
          })
      await withTimeout(client.connect(transport), 20_000, 'connecting took longer than 20 s')
      const listed = await withTimeout(client.listTools(), 15_000, 'listing tools took longer than 15 s')
      state.tools = listed.tools.map((t) => ({
        server: name,
        tool: t.name,
        fullName: mcpToolName(name, t.name),
        description: (t.description ?? '').slice(0, 1000),
        schema: (t.inputSchema ?? { type: 'object', properties: {} }) as Record<string, unknown>,
      }))
      state.status = 'ready'
      this.clients.set(name, client)
    } catch (err) {
      state.status = 'failed'
      state.error = err instanceof Error ? err.message : String(err)
    }
    this.changed()
  }

  // Switch a server off (closes it) or on again (connects)
  async setEnabled(name: string, on: boolean): Promise<void> {
    const state = this.servers.get(name)
    if (!state) return
    if (!on) {
      await this.clients.get(name)?.close().catch(() => undefined)
      this.clients.delete(name)
      this.servers.set(name, { ...state, status: 'off', tools: [], error: undefined, config: { ...state.config, disabled: true } })
      this.changed()
      return
    }
    await this.connect(name, { ...state.config, disabled: false }, state.source)
  }

  tools(): McpTool[] {
    return [...this.servers.values()].flatMap((s) => (s.status === 'ready' ? s.tools : []))
  }

  find(fullName: string): McpTool | undefined {
    return this.tools().find((t) => t.fullName === fullName)
  }

  async call(tool: McpTool, args: Record<string, unknown>, signal?: AbortSignal): Promise<{ text: string; isError: boolean }> {
    const client = this.clients.get(tool.server)
    if (!client) return { text: `MCP server ${tool.server} is not connected.`, isError: true }
    const result = (await client.callTool({ name: tool.tool, arguments: args }, undefined, { signal, timeout: 300_000 })) as {
      content?: { type: string; text?: string; mimeType?: string; resource?: { uri?: string; text?: string } }[]
      structuredContent?: unknown
      isError?: boolean
    }
    const parts = (result.content ?? []).map((c) =>
      c.type === 'text' ? (c.text ?? '') : c.type === 'resource' ? (c.resource?.text ?? `[resource ${c.resource?.uri ?? ''}]`) : `[${c.type}${c.mimeType ? ` ${c.mimeType}` : ''}]`,
    )
    if (!parts.length && result.structuredContent !== undefined) parts.push(JSON.stringify(result.structuredContent, null, 2))
    return { text: clip(parts.join('\n') || '(no output)'), isError: Boolean(result.isError) }
  }

  async close(): Promise<void> {
    await Promise.all([...this.clients.values()].map((c) => c.close().catch(() => undefined)))
    this.clients.clear()
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(message)), ms)
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e: unknown) => (clearTimeout(t), reject(e)),
    )
  })
}
