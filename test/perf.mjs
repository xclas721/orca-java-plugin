// Measures the language server on a real project: time until it is ready, how long typical questions
// take, and how much memory JDT LS uses. Runs the built worker with a fake Orca host, like the
// upgrade check. Usage: npm run build && node test/perf.mjs <project folder> [<a .java file in it>]
// The project folder is used in place (nothing is written into it; JDT LS keeps its data elsewhere).
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const project = path.resolve(process.argv[2] ?? '')
if (!process.argv[2] || !statSync(project, { throwIfNoEntry: false })?.isDirectory()) {
  console.error('usage: node test/perf.mjs <project folder> [<java file>]')
  process.exit(2)
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const javaFiles = (dir, out = []) => {
  for (const name of readdirSync(dir)) {
    if (name === 'target' || name === 'build' || name.startsWith('.')) continue
    const p = path.join(dir, name)
    if (statSync(p).isDirectory()) javaFiles(p, out)
    else if (name.endsWith('.java')) out.push(p)
  }
  return out
}
const all = javaFiles(project)
const main = process.argv[3] ? path.resolve(process.argv[3]) : all.filter((f) => /[\\/]src[\\/]main[\\/]/.test(f)).sort((a, b) => statSync(b).size - statSync(a).size)[0]
console.log(`${project}: ${all.length} .java files; opening ${path.relative(project, main)}`)

/** Working set of the java processes (MB), by pid. */
const javaMemory = () => {
  if (process.platform !== 'win32') return new Map()
  const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq java.exe', '/FO', 'CSV', '/NH'], { encoding: 'utf8' })
  return new Map(
    out
      .split(/\r?\n/)
      .filter((l) => l.startsWith('"java.exe"'))
      .map((l) => l.split('","'))
      .map((c) => [c[1], Math.round(Number(c[4].replace(/[^\d]/g, '')) / 1024)]),
  )
}
const before = javaMemory()

const handlers = new Map()
const orca = {
  log: (line) => /error|exception/i.test(line) && !/\[trace\]/.test(line) && console.log('  [log]', line.slice(0, 200)),
  panels: { handle: (name, fn) => handlers.set(name, fn), post() {} },
  commands: { register() {} },
  hooks: { on() {} },
  settings: { get: async () => ({ agentQueries: false }), onDidChange: () => ({ dispose() {} }) },
  host: {
    call: async (method) => {
      if (method === 'workspace.readContext') return { workspaceId: 'ws1', branch: 'main', displayName: 'ws', terminals: [] }
      if (method === 'workspace.list') return { workspaces: [{ id: 'ws1', kind: 'worktree', name: 'ws', path: project, branch: 'main', hostId: 'local' }], truncated: false }
      return { opened: true }
    },
  },
}
const { default: activate, deactivate } = await import(pathToFileURL(path.resolve('dist/worker.mjs')).href)
activate(orca)

const context = { panel: { id: 'perf', surface: 'editor', contributionId: 'java' }, signal: new AbortController().signal }
const call = (name, input = {}) => handlers.get(name)({ client: 'perf', ...input }, context)
const text = readFileSync(main, 'utf8')
const t0 = Date.now()
const attach = await call('attach', { text, path: main, locale: 'en' })
if (!attach.ok) throw new Error(attach.reason)
const uri = decodeURIComponent(attach.uri).toLowerCase()
let status = null
const steps = []
let openErrors = []
let diagnosticsAt = 0
const waiting = new Map()
let nextId = 1
;(async () => {
  for (;;) {
    const { messages, detached } = await call('poll')
    if (detached) return
    for (const m of messages) {
      if (m.method === 'orca-java/status') {
        if (status?.text !== m.params.text) steps.push(`${((Date.now() - t0) / 1000).toFixed(1)}s ${m.params.text}`)
        status = m.params
      }
      else if (m.method === 'textDocument/publishDiagnostics') {
        diagnosticsAt = Date.now()
        if (m.params.uri.toLowerCase() === uri) openErrors = m.params.diagnostics.filter((d) => (d.severity ?? 1) === 1)
      }
      else if (m.id !== undefined && m.method === undefined && waiting.has(m.id)) {
        waiting.get(m.id)(m)
        waiting.delete(m.id)
      } else if (m.id !== undefined && m.method) call('lsp', { messages: [{ jsonrpc: '2.0', id: m.id, result: null }] })
    }
  }
})()
const request = (method, params) => {
  const id = nextId++
  const started = Date.now()
  return new Promise((resolve) => {
    waiting.set(id, (m) => resolve({ ms: Date.now() - started, result: m.result, error: m.error }))
    call('lsp', { messages: [{ jsonrpc: '2.0', id, method, params }] })
  })
}
await request('initialize', { processId: null, rootUri: null, capabilities: { textDocument: { documentSymbol: { hierarchicalDocumentSymbolSupport: true } }, workspace: { symbol: {} } } })
call('lsp', { messages: [{ jsonrpc: '2.0', method: 'initialized', params: {} }, { jsonrpc: '2.0', method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'java', version: 1, text } } }] })
while (status?.state !== 'ready' && Date.now() - t0 < 900_000) {
  if (status?.state === 'error') throw new Error(status.text)
  await sleep(250)
}
const ready = Date.now() - t0
// Diagnostics for the open file, and the build settling (no new diagnostics for 5 s).
while (Date.now() - t0 < 900_000 && (diagnosticsAt === 0 || Date.now() - diagnosticsAt < 5000)) await sleep(250)
const settled = diagnosticsAt - t0

const results = [
  `ready: ${(ready / 1000).toFixed(1)} s`,
  `build settled (last diagnostics): ${(settled / 1000).toFixed(1)} s`,
  `errors in the open file: ${openErrors.length}${openErrors.length ? ` (first: line ${openErrors[0].range.start.line + 1}: ${openErrors[0].message})` : ''}`,
]
const lines = text.split(/\r?\n/)
const at = lines.findIndex((l) => /^\s*public\s+(static\s+)?[\w<>[\], ]+\s+\w+\(/.test(l))
const character = at >= 0 ? lines[at].search(/\w+\(/) : 0
for (const [label, method, params] of [
  ['document symbols', 'textDocument/documentSymbol', { textDocument: { uri } }],
  ['workspace symbol "String"', 'workspace/symbol', { query: 'String' }],
  ['references (a public method)', 'textDocument/references', { textDocument: { uri }, position: { line: Math.max(at, 0), character }, context: { includeDeclaration: false } }],
  ['completion', 'textDocument/completion', { textDocument: { uri }, position: { line: Math.max(at, 0), character } }],
]) {
  const r = await request(method, params)
  const count = Array.isArray(r.result) ? r.result.length : (r.result?.items?.length ?? (r.result ? 1 : 0))
  results.push(`${label}: ${r.ms} ms (${r.error ? `error ${r.error.message}` : `${count} results`})`)
}
const after = javaMemory()
const mine = [...after].filter(([pid]) => !before.has(pid))
results.push(`JDT LS memory (working set): ${mine.map(([pid, mb]) => `${mb} MB (pid ${pid})`).join(', ') || 'not measured'}`)
console.log(results.map((r) => `  ${r}`).join('\n'))
console.log(`  steps: ${steps.join(' | ')}`)
deactivate()
await sleep(1000)
process.exit(0)
