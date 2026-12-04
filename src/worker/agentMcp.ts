// The same language-server answers as the `orca-java` command (./agentQuery.ts), as MCP tools for
// the agents Orca launches: the manifest's `contributes.mcpServers` starts `node -e <MCP_LAUNCHER>`,
// which finds this script in the state folder (a manifest has no plugin-folder variable) and runs it.
// The script speaks MCP over stdio and forwards each tool call to the worker's local endpoint.

/** What `node -e` runs: finds mcp.mjs where the worker writes it (see agentDir / stateRoot). */
export const MCP_LAUNCHER =
  "const p=require('path'),o=require('os'),u=require('url'),f=require('fs'),e=process.env;" +
  "const d=e.ORCA_JAVA_AGENT_DIR||p.join(process.platform==='win32'?(e.LOCALAPPDATA||p.join(o.homedir(),'AppData','Local')):process.platform==='darwin'?p.join(o.homedir(),'Library','Caches'):(e.XDG_CACHE_HOME||p.join(o.homedir(),'.cache')),'orca-java','agent');" +
  "const s=p.join(d,'mcp.mjs');" +
  "if(!f.existsSync(s)){console.error('orca-java: the Java plugin has not set up its tools yet: open Orca and check that Brewhale is enabled');process.exit(1)}" +
  'import(u.pathToFileURL(s).href)'

export const MCP_SCRIPT = `#!/usr/bin/env node
// orca-java MCP server (stdio), written by the Orca Java plugin: the Java language server's answers
// as tools. Each call goes to the plugin's endpoint on 127.0.0.1 (port and token in endpoint.json).
import { readFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(fileURLToPath(import.meta.url))
const location = {
  type: 'string',
  description: 'A place in a Java file: path.java:line, then :column or :name, e.g. src/main/java/demo/Greeter.java:12:greet. Lines and columns are 1-based; the path is absolute or relative to the workspace.',
}
const at = { type: 'object', properties: { location }, required: ['location'] }
const TOOLS = [
  { name: 'java_definition', description: 'Where a Java name (class, method, field, variable) is declared.', inputSchema: at, args: (a) => ['definition', a.location] },
  { name: 'java_references', description: 'Every place that uses a Java name, across the project. Use before renaming, changing or deleting it.', inputSchema: at, args: (a) => ['references', a.location] },
  { name: 'java_callers', description: 'The methods that call a method, with where.', inputSchema: at, args: (a) => ['callers', a.location] },
  { name: 'java_implementations', description: 'The implementations of an interface, abstract class or method.', inputSchema: at, args: (a) => ['implementations', a.location] },
  { name: 'java_subtypes', description: 'The classes that directly extend or implement a type.', inputSchema: at, args: (a) => ['subtypes', a.location] },
  { name: 'java_supertypes', description: 'What a type directly extends and implements.', inputSchema: at, args: (a) => ['supertypes', a.location] },
  { name: 'java_hover', description: 'The type, signature and Javadoc of a Java name.', inputSchema: at, args: (a) => ['hover', a.location] },
  {
    name: 'java_outline',
    description: 'The types and members of a Java file, with line numbers (Lombok-generated members included).',
    inputSchema: { type: 'object', properties: { file: { type: 'string', description: 'The .java file, absolute or relative to the workspace.' } }, required: ['file'] },
    args: (a) => ['outline', a.file],
  },
  {
    name: 'java_symbols',
    description: 'Find classes, methods and fields by name across the project and its libraries.',
    inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'A name or part of one, e.g. Greeter or greet.' } }, required: ['query'] },
    args: (a) => ['symbols', a.query],
  },
  {
    name: 'java_problems',
    description: 'The compile errors (and warnings) right now, after your edits: waits for the rebuild of files just changed on disk.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Only this file or folder (absolute or relative to the workspace). Default: the whole workspace.' },
        errorsOnly: { type: 'boolean', description: 'Leave warnings out.' },
      },
    },
    args: (a) => ['problems', ...(a.errorsOnly ? ['--errors'] : []), ...(a.path ? [a.path] : [])],
  },
  { name: 'java_api_changes', description: 'Public and protected API added or removed since the last git commit, per type.', inputSchema: { type: 'object', properties: {} }, args: () => ['api-changes'] },
]

function ask(args) {
  return new Promise((resolve) => {
    let endpoint
    try {
      endpoint = JSON.parse(readFileSync(path.join(dir, 'endpoint.json'), 'utf8'))
    } catch {
      return resolve({ ok: false, text: 'The Orca Java plugin is not running: open Orca and check that Brewhale is enabled.' })
    }
    const body = JSON.stringify({ token: endpoint.token, cwd: process.cwd(), args })
    const request = http.request(
      { host: '127.0.0.1', port: endpoint.port, method: 'POST', path: '/query', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } },
      (response) => {
        let out = ''
        response.setEncoding('utf8')
        response.on('data', (chunk) => (out += chunk))
        response.on('end', () => resolve({ ok: response.statusCode === 200, text: out.replace(/^orca-java: /, '') }))
      },
    )
    request.setTimeout(150000, () => request.destroy(new Error('timed out')))
    request.on('error', (error) => resolve({ ok: false, text: 'Cannot reach the Orca Java plugin (' + error.message + '). Is Orca open?' }))
    request.end(body)
  })
}

const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n')
const VERSIONS = ['2024-11-05', '2025-03-26', '2025-06-18']

async function handle(message) {
  const { id, method, params } = message
  if (id === undefined || id === null) return // a notification
  const reply = (result) => send({ jsonrpc: '2.0', id, result })
  if (method === 'initialize') {
    const asked = params && params.protocolVersion
    return reply({
      protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[VERSIONS.length - 1],
      capabilities: { tools: {} },
      serverInfo: { name: 'orca-java', version: '1' },
      instructions: 'Answers from the Java language server in Orca. The first question about a project starts its server, which can take a minute; unsaved changes in Java editor tabs are included. Prefer these tools over grep for Java declarations, uses, callers, types and compile errors. Before changing, renaming or deleting a method, field or type, list its uses with java_references (or java_callers). After editing Java files, check java_problems with errorsOnly before building or running tests.',
    })
  }
  if (method === 'ping') return reply({})
  if (method === 'tools/list') return reply({ tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) })
  if (method === 'tools/call') {
    const tool = TOOLS.find((t) => t.name === (params && params.name))
    if (!tool) return send({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Unknown tool ' + (params && params.name) } })
    const args = tool.args((params && params.arguments) || {})
    if (args.some((a) => typeof a !== 'string' || !a)) return reply({ content: [{ type: 'text', text: 'Missing or empty argument.' }], isError: true })
    const { ok, text } = await ask(args)
    return reply({ content: [{ type: 'text', text }], isError: !ok })
  }
  send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + method } })
}

const lines = readline.createInterface({ input: process.stdin })
lines.on('line', (line) => {
  if (!line.trim()) return
  let message
  try {
    message = JSON.parse(line)
  } catch {
    return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
  }
  handle(message).catch((error) => send({ jsonrpc: '2.0', id: message.id ?? null, error: { code: -32603, message: String(error && error.message || error) } }))
})
lines.on('close', () => process.exit(0))
`
