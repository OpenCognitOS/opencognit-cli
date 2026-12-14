// Tiny MCP server for tests: one tool "echo" (JSON-RPC over stdio, one message per line)
import readline from 'node:readline'
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n')
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.id === undefined) return
  if (msg.method === 'initialize') return send({ id: msg.id, result: { protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'echo', version: '1.0.0' } } })
  if (msg.method === 'tools/list')
    return send({ id: msg.id, result: { tools: [{ name: 'echo', description: 'Repeat the text', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }] } })
  if (msg.method === 'tools/call') return send({ id: msg.id, result: { content: [{ type: 'text', text: `echo: ${msg.params.arguments.text}` }] } })
  send({ id: msg.id, error: { code: -32601, message: 'not found' } })
})
