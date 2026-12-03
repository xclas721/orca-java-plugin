// Headless check of dist/worker.mjs: a fake Orca host plus a fake frame that behaves like
// monaco-editor's LSP client (initialize with rootUri null, lower-cased URIs, own request ids).
// usage: node test/worker-smoke.mjs <workspaceRoot> <javaFile> <line0>:<char0>[,<line0>:<char0>...]
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const [workspaceRoot, javaFile, positionsArg = '0:0'] = process.argv.slice(2)
const handlers = new Map()
const logs = []
const orca = {
  log: (line) => logs.push(line) && console.log('  [log]', line),
  panels: { handle: (name, fn) => handlers.set(name, fn), post() {} },
  settings: { get: async () => ({}), onDidChange: () => ({ dispose() {} }) },
  host: {
    call: async (method) => {
      if (method === 'workspace.readContext') return { workspaceId: 'ws1', branch: 'main', displayName: 'ws', terminals: [] }
      if (method === 'workspace.list') return { workspaces: [{ id: 'ws1', kind: 'worktree', name: 'ws', path: workspaceRoot, branch: 'main', hostId: 'local' }], truncated: false }
      if (method === 'editor.open') return { opened: true }
      throw new Error(`unexpected host call ${method}`)
    },
  },
}
const { default: activate } = await import(pathToFileURL(path.resolve('dist/worker.mjs')).href)
activate(orca)

const panel = { panel: { id: 'p1', surface: 'editor', contributionId: 'java' }, signal: new AbortController().signal }
const call = (name, input) => handlers.get(name)(input, panel)
const t0 = Date.now()
const text = readFileSync(javaFile, 'utf8')
const attach = await call('attach', { text })
console.log('attach:', JSON.stringify(attach))
if (!attach.ok) process.exit(1)

// What Monaco's client would send: lower-cased, unescaped URI.
const clientUri = decodeURIComponent(attach.uri).toLowerCase()
let nextId = 1
const waiting = new Map()
const request = (method, params) => {
  const id = nextId++
  call('lsp', { messages: [{ jsonrpc: '2.0', id, method, params }] })
  return new Promise((resolve) => waiting.set(id, { resolve, at: Date.now() }))
}
const notify = (method, params) => call('lsp', { messages: [{ jsonrpc: '2.0', method, params }] })

let ready = false
let diagnostics = null
;(async () => {
  for (;;) {
    const { messages, detached } = await call('poll')
    if (detached) return console.log('DETACHED')
    for (const m of messages) {
      if (m.method === 'orca-java/status') {
        console.log(`  status [${m.params.state}] ${m.params.text}`)
        if (m.params.state === 'ready') ready = true
      } else if (m.method === 'textDocument/publishDiagnostics') {
        diagnostics = m.params
      } else if (m.id !== undefined && waiting.has(m.id)) {
        const w = waiting.get(m.id)
        waiting.delete(m.id)
        w.resolve({ ...m, ms: Date.now() - w.at })
      }
    }
  }
})()

const init = await request('initialize', { processId: null, rootUri: null, capabilities: {
  textDocument: { completion: { completionItem: { snippetSupport: true }, dynamicRegistration: true }, hover: { contentFormat: ['markdown', 'plaintext'] }, definition: {}, publishDiagnostics: {} },
} })
console.log(`initialize: ${init.ms}ms, completion=${!!init.result?.capabilities?.completionProvider}, rename=${!!init.result?.capabilities?.renameProvider}, semanticTokens=${!!init.result?.capabilities?.semanticTokensProvider}`)
notify('initialized', {})
notify('textDocument/didOpen', { textDocument: { uri: clientUri, languageId: 'java', version: 1, text } })
for (let i = 0; i < 240 && !ready; i++) await new Promise((r) => setTimeout(r, 500))
await new Promise((r) => setTimeout(r, 3000))
console.log(`ready after ${Date.now() - t0}ms`)
console.log('diagnostics:', diagnostics ? `${diagnostics.uri} -> ${JSON.stringify(diagnostics.diagnostics.map((d) => `${d.range.start.line + 1}: ${d.message}`))}` : 'none received')

for (const pos of positionsArg.split(',')) {
  const [line, character] = pos.split(':').map(Number)
  const at = { textDocument: { uri: clientUri }, position: { line, character } }
  const def = await request('textDocument/definition', at)
  const defs = (def.result ?? []).map((l) => `${(l.uri ?? l.targetUri).split('/').slice(-2).join('/')}:${(l.range ?? l.targetRange).start.line + 1}`)
  const hover = await request('textDocument/hover', at)
  const hv = hover.result?.contents
  const hoverText = JSON.stringify(Array.isArray(hv) ? hv[0] : hv)?.slice(0, 120)
  const refs = await request('textDocument/references', { ...at, context: { includeDeclaration: false } })
  console.log(`@${line + 1}:${character + 1} definition ${def.ms}ms ${JSON.stringify(defs)} | hover ${hover.ms}ms ${hoverText} | references ${refs.ms}ms ${refs.result?.length ?? 0}`)
}
// Completion after "person." on a fresh line inside main(): type it, ask, then undo.
const lines = text.split(/\r?\n/)
const insertLine = lines.findIndex((l) => l.includes('System.out'))
if (insertLine > 0) {
  const edited = [...lines.slice(0, insertLine), '        person.', ...lines.slice(insertLine)].join('\n')
  notify('textDocument/didChange', { textDocument: { uri: clientUri, version: 2 }, contentChanges: [{ text: edited }] })
  const completion = await request('textDocument/completion', { textDocument: { uri: clientUri }, position: { line: insertLine, character: 15 } })
  const items = completion.result?.items ?? completion.result ?? []
  console.log(`completion ${completion.ms}ms: ${items.length} items, e.g. ${items.slice(0, 8).map((i) => i.label).join(' | ')}`)
  const size = JSON.stringify(completion.result).length
  console.log(`completion payload ${(size / 1024).toFixed(1)} KiB`)
  diagnostics = null
  const broken = [...lines.slice(0, insertLine), '        int broken = person.getName();', ...lines.slice(insertLine)].join('\n')
  notify('textDocument/didChange', { textDocument: { uri: clientUri, version: 3 }, contentChanges: [{ text: broken }] })
  const sentAt = Date.now()
  while (!diagnostics?.diagnostics?.length && Date.now() - sentAt < 15000) await new Promise((r) => setTimeout(r, 100))
  console.log(`diagnostics after edit (${Date.now() - sentAt}ms):`, JSON.stringify(diagnostics?.diagnostics?.map((d) => `${d.range.start.line + 1}: ${d.message}`) ?? []), 'uri form:', diagnostics?.uri === clientUri ? 'client form OK' : diagnostics?.uri)
  notify('textDocument/didChange', { textDocument: { uri: clientUri, version: 4 }, contentChanges: [{ text }] })
}
await call('detach')
console.log(`total ${Date.now() - t0}ms`)
setTimeout(() => process.exit(0), 500)
