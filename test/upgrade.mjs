// Upgrade check: runs the built worker (dist/worker.mjs) against a copy of test/fixtures/sample-maven with
// a fake Orca host and a fake editor frame that talks like Monaco's LSP client, and exercises every
// JDT LS feature the plugin relies on. Run it before bumping JDT LS, the JRE or Lombok in
// src/worker/components.ts, and against a candidate build with --jdtls.
//
//   npm run build && node test/upgrade.mjs [--jdtls <dir>] [--java <home>] [--lombok <jar|off>] [--lombok-matrix] [--keep]
//
// --lombok-matrix  also restarts the server with every Lombok in ~/.m2 and reports which ones still
//                  generate getters with this JDT LS (to set MIN_PROJECT_LOMBOK in src/worker/lombok.ts).
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const args = process.argv.slice(2)
const option = (name) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}
const settings = {
  ...(option('--jdtls') ? { jdtlsHome: option('--jdtls') } : {}),
  ...(option('--java') ? { serverJavaHome: option('--java') } : {}),
  ...(option('--lombok') ? { lombokJar: option('--lombok') } : {}),
}
const READY_MS = 240_000

// A private copy: rename writes files, and the JDT LS workspace is keyed by the folder.
const scratch = mkdtempSync(path.join(os.tmpdir(), 'orca-java-upgrade-'))
const workspace = path.join(scratch, 'sample-maven')
cpSync(path.resolve('test/fixtures/sample-maven'), workspace, { recursive: true, filter: (src) => !/[\\/]target([\\/]|$)/.test(src) })
const file = (rel) => path.join(workspace, 'src/main/java/demo', rel)
// A test that fails every other run (a counter file outlives each test JVM), for repeated runs.
const flakyCounter = path.join(scratch, 'flaky-count').split(path.sep).join('/')
writeFileSync(
  path.join(workspace, 'src/test/java/demo/FlakyTest.java'),
  `package demo;

import java.nio.file.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class FlakyTest {
    @Test
    void sometimes() throws Exception {
        Path p = Paths.get("${flakyCounter}");
        int n = Files.exists(p) ? Integer.parseInt(Files.readString(p).trim()) : 0;
        Files.writeString(p, String.valueOf(n + 1));
        assertEquals(0, n % 2, "odd run");
    }

    @Test
    void always() {
        assertTrue(true);
    }
}
`,
)
// A failing test, so the fixture itself stays green.
writeFileSync(
  path.join(workspace, 'src/test/java/demo/FailingTest.java'),
  [
    'package demo;',
    '',
    'import static org.junit.jupiter.api.Assertions.assertEquals;',
    '',
    'import demo.model.Person;',
    'import org.junit.jupiter.api.Test;',
    '',
    'class FailingTest {',
    '    @Test',
    '    void wrongGreeting() {',
    '        Person person = new Person();',
    '        person.setName("Orca");',
    '        assertEquals("Hi, Orca (0)", new Greeter().greet(person));',
    '    }',
    '}',
    '',
  ].join('\n'),
)

let failures = 0
const results = []
const check = (ok, what, detail = '') => {
  results.push({ ok: !!ok, what })
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures++
  return !!ok
}

// ---- fake Orca host ----
const extraWorkspaces = []
// The workspace Orca has focused (the trust commands act on it), and the status bar item's last update.
let focusedId = 'ws1'
let statusBar = null
const handlers = new Map()
const commands = new Map()
const hooks = new Map()
let settingsListener = () => {}
const logs = []
const orca = {
  log: (line) => {
    logs.push(line)
    if ((/error|exception|failed|cannot/i.test(line) || /\[run\] (hot|redefine)/.test(line) || /\[worker\] (restarting|cleaning)/.test(line)) && !/\[trace\]/.test(line)) console.log('  [log]', line.slice(0, /bundle/i.test(line) ? 9000 : 300))
  },
  panels: { handle: (name, fn) => handlers.set(name, fn), post() {} },
  commands: { register: (id, fn) => commands.set(id, fn) },
  hooks: { on: (name, fn) => hooks.set(name, fn) },
  settings: { get: async () => ({ ...settings }), onDidChange: (fn) => ((settingsListener = fn), { dispose() {} }) },
  host: {
    call: async (method, params) => {
      if (method === 'workspace.readContext') return { workspaceId: focusedId, branch: 'main', displayName: 'ws', terminals: [] }
      if (method === 'statusBar.update') return ((statusBar = params), { ok: true })
      if (method === 'workspace.list') return { workspaces: [{ id: 'ws1', kind: 'worktree', name: 'ws', path: workspace, branch: 'main', hostId: 'local' }, ...extraWorkspaces], truncated: false }
      if (method === 'editor.open') return { opened: true }
      throw new Error(`unexpected host call ${method}`)
    },
  },
}
// The agents' command goes to the scratch folder, not over a real Orca's.
process.env.ORCA_JAVA_AGENT_DIR = path.join(scratch, 'agent')
const { default: activate, deactivate } = await import(pathToFileURL(path.resolve('dist/worker.mjs')).href)
activate(orca)

// ---- fake editor frame (one tab) ----
class Tab {
  constructor(id, javaFile) {
    this.id = id
    this.file = javaFile
    this.context = { panel: { id, surface: 'editor', contributionId: 'java' }, signal: new AbortController().signal }
  }
  call(name, input = {}) {
    return handlers.get(name)({ client: 'test', ...input }, this.context)
  }
  async open() {
    this.text = readFileSync(this.file, 'utf8')
    this.attach = await this.call('attach', { text: this.text, path: this.file, locale: 'zh-TW' })
    if (!this.attach.ok) throw new Error(`attach failed: ${this.attach.reason}`)
    // Monaco's LSP client lower-cases URIs (the hub restores them); the tab's own requests use the
    // model's URI: decoded, on-disk case, lower-case drive.
    this.uri = decodeURIComponent(this.attach.uri).toLowerCase()
    this.modelUri = decodeURIComponent(this.attach.uri).replace(/^file:\/+([A-Za-z]):/, (_m, d) => `file:///${d.toLowerCase()}:`)
    this.nextId = 1
    this.waiting = new Map()
    this.status = null
    this.diagnostics = null
    this.detached = false
    this.version = 1
    this.statuses = []
    this.applied = []
    this.run = null
    this.output = ''
    this.breaks = null
    this.polling = this.pollLoop()
    const t0 = Date.now()
    this.init = await this.request('initialize', {
      processId: null,
      rootUri: null,
      capabilities: {
        textDocument: {
          completion: { completionItem: { snippetSupport: true } },
          hover: { contentFormat: ['markdown', 'plaintext'] },
          definition: {}, references: {}, rename: { prepareSupport: true }, codeAction: { codeActionLiteralSupport: { codeActionKind: { valueSet: ['', 'quickfix', 'refactor', 'source'] } }, resolveSupport: { properties: ['edit'] } },
          documentSymbol: { hierarchicalDocumentSymbolSupport: true }, publishDiagnostics: {},
          callHierarchy: {}, typeHierarchy: {},
        },
        workspace: { symbol: {} },
      },
    })
    this.notify('initialized', {})
    this.notify('textDocument/didOpen', { textDocument: { uri: this.uri, languageId: 'java', version: 1, text: this.text } })
    while (this.status?.state !== 'ready' && !this.detached && Date.now() - t0 < READY_MS) {
      if (this.status?.state === 'error') throw new Error(`server error: ${this.status.text}`)
      await sleep(250)
    }
    if (this.status?.state !== 'ready') throw new Error(`not ready after ${READY_MS / 1000}s (${this.status?.text})`)
    return Date.now() - t0
  }
  async pollLoop() {
    for (;;) {
      const { messages, detached } = await this.call('poll')
      if (detached) {
        this.detached = true
        for (const w of this.waiting.values()) w.resolve({ error: { message: 'detached' } })
        return
      }
      for (const m of messages) {
        if (m.method === 'orca-java/status') {
          this.status = m.params
          if (this.statuses[this.statuses.length - 1] !== m.params.text) this.statuses.push(m.params.text)
        } else if (m.method === 'textDocument/publishDiagnostics' && m.params.uri.toLowerCase() === this.uri) this.diagnostics = m.params.diagnostics
        else if (m.method === 'orca-java/applyEdits') this.applied.push(m.params)
        else if (m.method === 'orca-java/run') this.run = m.params
        else if (m.method === 'orca-java/runOutput') this.output = (m.params.reset ? '' : this.output) + m.params.chunks.map((c) => c.text).join('')
        else if (m.method === 'orca-java/breakpoints' && m.params.uri.toLowerCase() === this.modelUri.toLowerCase()) this.breaks = m.params.breakpoints
        else if (m.id !== undefined && this.waiting.has(m.id) && m.method === undefined) {
          const w = this.waiting.get(m.id)
          this.waiting.delete(m.id)
          w.resolve(m)
        } else if (m.id !== undefined && m.method) {
          // Server -> client requests reach the frame only for client-side features; answer null.
          this.call('lsp', { messages: [{ jsonrpc: '2.0', id: m.id, result: null }] })
        }
      }
    }
  }
  request(method, params) {
    // A tab the worker has detached (its server restarted) gets no answers: say so at once rather
    // than wait for ever, and give up on any request after two minutes, so a hang shows up as a
    // failure with its name instead of a cancelled CI job.
    if (this.detached) return Promise.resolve({ error: { message: `detached before ${method}` } })
    const id = this.nextId++
    this.call('lsp', { messages: [{ jsonrpc: '2.0', id, method, params }] })
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id)
        console.log(`  [test] ${this.id}: no answer to ${method} after 120 s`)
        resolve({ error: { message: `timeout: ${method}` } })
      }, 120_000)
      this.waiting.set(id, { resolve: (m) => (clearTimeout(timer), resolve(m)) })
    })
  }
  notify(method, params) {
    this.call('lsp', { messages: [{ jsonrpc: '2.0', method, params }] })
  }
  at(line, character) {
    return { textDocument: { uri: this.uri }, position: { line, character } }
  }
  /** 0-based position of `needle` (its `offset`-th character) on the line containing `lineText`. */
  find(lineText, needle, offset = 0) {
    const lines = this.text.split(/\r?\n/)
    const line = lines.findIndex((l) => l.includes(lineText))
    return this.at(line, lines[line].indexOf(needle) + offset)
  }
  /** A request the tab makes itself (symbol search, tree panel, client commands): URIs in model form. */
  async javaRequest(method, params) {
    try {
      return await this.call('javaRequest', { method, params: JSON.parse(JSON.stringify(params).split(this.uri).join(this.modelUri)) })
    } catch (error) {
      return { error: error?.message ?? String(error) }
    }
  }
  async close() {
    await this.call('detach')
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
/** A java to start a debuggee with: JAVA_HOME's, else the JRE the plugin downloaded. */
function findJava() {
  const exe = process.platform === 'win32' ? 'java.exe' : 'java'
  if (process.env.JAVA_HOME && existsSync(path.join(process.env.JAVA_HOME, 'bin', exe))) return path.join(process.env.JAVA_HOME, 'bin', exe)
  const base = process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'orca-java') : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Caches', 'orca-java') : path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'orca-java')
  const search = (dir, depth) => {
    if (depth < 0 || !existsSync(dir)) return null
    if (existsSync(path.join(dir, 'bin', exe))) return path.join(dir, 'bin', exe)
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const found = search(path.join(dir, entry.name), depth - 1)
      if (found) return found
    }
    return null
  }
  return search(path.join(base, 'runtime'), 4)
}
async function freePort() {
  const net = await import('node:net')
  return new Promise((resolve) => {
    const server = net.createServer()
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}
const uris = (result) => (Array.isArray(result) ? result : result ? [result] : []).map((l) => l.uri ?? l.targetUri)

// The person's trust decisions (src/worker/trust.ts) live in the real state folder: the scratch
// folders this run adds are taken out again at the end.
const trustFile = path.join(process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'orca-java') : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Caches', 'orca-java') : path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'orca-java'), 'state', 'trust.json')
const readTrust = () => {
  try {
    return JSON.parse(readFileSync(trustFile, 'utf8')).folders ?? []
  } catch {
    return []
  }
}
const writeTrust = (folders) => {
  mkdirSync(path.dirname(trustFile), { recursive: true })
  writeFileSync(trustFile, JSON.stringify({ folders }, null, 2) + '\n')
}
const trustFolder = (folder) => writeTrust([...readTrust().filter((d) => d.folder !== folder), { folder, trusted: true }])

try {
  // A workspace nobody has decided on: the syntax server only, nothing of the project runs. The
  // question comes once; trusting restarts the server with the build imported.
  {
    const untrusted = new Tab('app', file('App.java'))
    await untrusted.open()
    check(untrusted.attach.trust === 'unknown' && untrusted.attach.askTrust === true, `trust: a new workspace is not trusted and the tab asks — ${JSON.stringify({ trust: untrusted.attach.trust, ask: untrusted.attach.askTrust, folder: untrusted.attach.trustFolder })}`)
    const second = await new Tab('second', file('Greeter.java')).call('attach', { text: readFileSync(file('Greeter.java'), 'utf8'), path: file('Greeter.java') })
    check(second.ok && second.askTrust === false, 'trust: asked once per workspace')
    await new Tab('second', file('Greeter.java')).call('detach')
    const untrustedInfo = String(await commands.get('runtimeInfo')())
    check(untrustedInfo.includes('還沒被信任') && untrustedInfo.includes('未啟用'), 'trust: runtime info says lightweight because not trusted, run/debug/test off')
    const answered = await untrusted.call('trust', { trusted: true })
    check(answered.ok && answered.folder === realpathSync.native(workspace), `trust: the workspace is trusted — ${JSON.stringify(answered)}`)
    const t0 = Date.now()
    while (!untrusted.detached && Date.now() - t0 < 20_000) await sleep(200)
    check(untrusted.detached, 'trust: trusting restarts the server (the tab reloads)')
  }

  let app = new Tab('app', file('App.java'))
  const startMs = await app.open()
  check(true, `server ready in ${(startMs / 1000).toFixed(1)}s`, app.statuses.slice(0, 4).join(' → '))
  check(app.attach.trust === 'trusted' && !app.attach.askTrust, 'trust: remembered, not asked again')
  // On a machine whose Maven cache had no Lombok yet (a fresh CI runner), this first server runs the
  // bundled Lombok and the import has just downloaded the project's: the next reload switches to it,
  // which restarts the server. Do that reload now, so the setting changes below start steady.
  {
    settingsListener()
    const t0 = Date.now()
    while (!app.detached && Date.now() - t0 < 10_000) await sleep(250)
    if (app.detached) {
      check(true, "the project's own Lombok, downloaded by the import, is picked up on the next reload (a restart)")
      app = new Tab('app', file('App.java'))
      await app.open()
    }
  }
  const caps = app.init.result?.capabilities ?? {}
  for (const cap of ['completionProvider', 'hoverProvider', 'definitionProvider', 'referencesProvider', 'renameProvider', 'codeActionProvider', 'documentSymbolProvider', 'workspaceSymbolProvider', 'callHierarchyProvider', 'typeHierarchyProvider', 'documentFormattingProvider']) {
    check(caps[cap], `initialize: ${cap}`)
  }
  const info = await app.call('runtimeInfo')
  check(info.lines?.some((l) => l.startsWith('JDT LS')), 'runtime info', `\n       ${info.lines.join('\n       ')}`)

  // Saving with no save actions turned on leaves the text alone (and does not wait for the tab).
  {
    const started = Date.now()
    const saved = await hooks.get('editor.save.before')?.({ path: file('App.java'), text: 'x' }, () => 'changed')
    check(saved === undefined && Date.now() - started < 500, 'save with no save actions: unchanged, no wait', `${saved} in ${Date.now() - started} ms`)
  }

  // Diagnostics: the fixture compiles cleanly only if Lombok generated the accessors.
  const t = Date.now()
  while (app.diagnostics === null && Date.now() - t < 20_000) await sleep(200)
  const errors = (app.diagnostics ?? []).filter((d) => (d.severity ?? 1) === 1)
  check(app.diagnostics !== null && errors.length === 0, 'App.java has no errors (Lombok setters resolve)', errors.map((d) => d.message).join('; '))

  // Completion on person. lists Lombok's getName.
  const lines = app.text.split(/\r?\n/)
  const at = lines.findIndex((l) => l.includes('System.out'))
  const edited = [...lines.slice(0, at), '        person.', ...lines.slice(at)].join('\n')
  app.notify('textDocument/didChange', { textDocument: { uri: app.uri, version: ++app.version }, contentChanges: [{ text: edited }] })
  const completion = await app.request('textDocument/completion', app.at(at, 15))
  const labels = (completion.result?.items ?? completion.result ?? []).map((i) => i.label)
  check(labels.some((l) => String(l).startsWith('getName')), 'completion includes Lombok getName()', `${labels.length} items`)
  app.notify('textDocument/didChange', { textDocument: { uri: app.uri, version: ++app.version }, contentChanges: [{ text: app.text }] })

  // Navigation within the project.
  const greet = app.find('new Greeter().greet', 'greet(', 1)
  const def = await app.request('textDocument/definition', greet)
  check(uris(def.result).some((u) => u?.toLowerCase().endsWith('greeter.java')), 'definition → Greeter.java', JSON.stringify(uris(def.result)))
  const hover = await app.request('textDocument/hover', greet)
  check(JSON.stringify(hover.result?.contents ?? '').includes('greet'), 'hover shows greet()')
  const refs = await app.request('textDocument/references', { ...app.find('Person person', 'Person', 1), context: { includeDeclaration: false } })
  check((refs.result?.length ?? 0) >= 3, 'references to Person', `${refs.result?.length ?? 0} found`)

  // The agents' command (src/worker/agentQuery.ts): the same answers, from a terminal.
  {
    // Not execFileSync: the worker answering it runs in this process.
    const { execFile } = await import('node:child_process')
    const agent = (...args) =>
      new Promise((resolve) =>
        execFile(process.execPath, [path.join(scratch, 'agent', 'orca-java.mjs'), ...args], { cwd: workspace, encoding: 'utf8', timeout: 120_000 }, (error, stdout, stderr) =>
          resolve(error ? `exit ${error.code}: ${stderr || stdout}` : stdout),
        ),
      )
    const callers = await agent('callers', 'src/main/java/demo/Greeter.java:7:greet')
    const brief = (text, n) => text.split('\n').slice(0, n).join(' | ')
    check(/App\.java:10:/.test(callers) && /GreeterTest\.java/.test(callers), 'agent command: callers of Greeter.greet, in App and the test', brief(callers, 4))
    const definition = await agent('definition', 'src/main/java/demo/App.java:10:greet')
    check(/^src\/main\/java\/demo\/Greeter\.java:7:/m.test(definition), 'agent command: definition, as a path relative to the terminal folder', brief(definition, 2))
    const outline = await agent('outline', 'src/main/java/demo/Greeter.java')
    check(/class Greeter/.test(outline) && /greet\(Person\)/.test(outline), 'agent command: outline', brief(outline, 3))
    const symbols = await agent('symbols', 'Greeter')
    check(/Greeter\.java/.test(symbols), 'agent command: symbol search', brief(symbols, 2))
    const subtypes = await agent('subtypes', 'src/main/java/demo/Greeting.java:6:Greeting')
    check(/Greeter\s+src\/main\/java\/demo\/Greeter\.java:5:/.test(subtypes), 'agent command: subtypes of the Greeting interface', brief(subtypes, 2))
    // The MCP server Orca would start for its agents (contributes.mcpServers), from another folder.
    {
      const { spawn } = await import('node:child_process')
      const manifest = JSON.parse(readFileSync('orca-plugin.json', 'utf8'))
      const entry = manifest.contributes.mcpServers[0]
      const mcp = spawn(entry.command, entry.args, { cwd: os.tmpdir(), env: { ...process.env, ORCA_JAVA_AGENT_DIR: path.join(scratch, 'agent') }, stdio: ['pipe', 'pipe', 'ignore'] })
      const replies = new Map()
      let buffer = ''
      mcp.stdout.setEncoding('utf8')
      mcp.stdout.on('data', (chunk) => {
        buffer += chunk
        for (let nl = buffer.indexOf('\n'); nl >= 0; nl = buffer.indexOf('\n')) {
          const message = JSON.parse(buffer.slice(0, nl))
          buffer = buffer.slice(nl + 1)
          replies.set(message.id, message)
        }
      })
      let id = 0
      const rpc = async (method, params) => {
        const mine = ++id
        mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: mine, method, params }) + '\n')
        for (const started = Date.now(); !replies.has(mine) && Date.now() - started < 60_000; ) await sleep(50)
        return replies.get(mine)
      }
      try {
        await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'upgrade', version: '0' } })
        const refs = (await rpc('tools/call', { name: 'java_references', arguments: { location: 'src/main/java/demo/Greeter.java:7:greet' } }))?.result
        const text = String(refs?.content?.[0]?.text ?? '')
        check(refs?.isError === false && /App\.java:10:/.test(text) && /GreeterTest\.java/.test(text), 'MCP server (as the manifest starts it): java_references through the real language server', brief(text, 3))
      } finally {
        mcp.kill()
      }
    }

    // An agent's edit on disk, asked about at once: the answer waits for the rebuild.
    const brokenFile = file('Broken.java')
    writeFileSync(brokenFile, 'package demo;\n\npublic class Broken {\n    int x = "not a number";\n}\n')
    const broken = await agent('problems', '--errors', 'src/main/java/demo/Broken.java')
    check(/Broken\.java:4:\d+: error:/.test(broken), 'agent command: a file just written on disk, asked about at once, shows its error', brief(broken, 2))
    rmSync(brokenFile)
    const fixed = await agent('problems', '--errors')
    check(/^No Java problems/.test(fixed), 'agent command: deleted again, the error is gone', brief(fixed, 2))
    const problems = await agent('problems')
    check(/^Java problems in this folder \(0 errors, /.test(problems), "agent command: problems of the project (no errors, the fixture's warnings)", brief(problems, 2))

    // Agents only, no Java tab: a project nobody opened gets its server when an agent asks. Until the
    // person trusts it, that server is the syntax server and the answer says how to trust it.
    {
      const agentOnly = path.join(scratch, 'agent-only')
      cpSync(path.resolve('test/fixtures/sample-maven'), agentOnly, { recursive: true, filter: (src) => !/[\\/]target([\\/]|$)/.test(src) })
      extraWorkspaces.push({ id: 'ws-agent', kind: 'folder', name: 'agent-only', path: agentOnly, branch: 'main', hostId: 'local' })
      // No tab has told this run's worker what the editor supports yet: start from the default.
      rmSync(path.join(scratch, 'agent', 'client-capabilities.json'), { force: true })
      const askIn = (cwd, ...args) =>
        new Promise((resolve) =>
          execFile(process.execPath, [path.join(scratch, 'agent', 'orca-java.mjs'), ...args], { cwd, encoding: 'utf8', timeout: 160_000 }, (error, stdout, stderr) =>
            resolve(error ? `exit ${error.code}: ${stderr || stdout}` : stdout),
          ),
        )
      // A slow runner may still be importing after the worker's 90 s: the answer says to ask again.
      const ask = async (...args) => {
        const first = await askIn(agentOnly, ...args)
        return /still starting/.test(first) ? askIn(agentOnly, ...args) : first
      }
      const light = await ask('outline', 'src/main/java/demo/Greeter.java')
      check(/class Greeter/.test(light) && /Java: Trust Current Workspace/.test(light), 'agents only: a project nobody opened answers from a server started for the question, lightweight until trusted, and says how to trust it', brief(light, 3))
      const lightDef = await ask('definition', 'src/main/java/demo/App.java:7:Person')
      check(/model\/Person\.java:7:/.test(lightDef), 'agents only: lightweight, definition finds a class in a file nobody asked about yet (the sources were announced)', brief(lightDef, 2))
      const lightProblems = await ask('problems', '--errors')
      check(/"problems" needs the project's build imported/.test(lightProblems) && /Maven or Gradle/.test(lightProblems) && !/No Java problems/.test(lightProblems), 'agents only: lightweight, problems says it cannot check compile errors instead of reporting none', brief(lightProblems, 2))
      const lightRefs = await ask('references', 'src/main/java/demo/Greeter.java:7:greet')
      check(/"references" needs the project's build imported/.test(lightRefs) && /Trust Current Workspace/.test(lightRefs) && !/Internal error/.test(lightRefs), 'agents only: lightweight, references says it needs the project trusted instead of an LSP error', brief(lightRefs, 2))
      await sleep(600)
      check(statusBar?.tone === 'warning' && /Trust Current Workspace/.test(statusBar?.tooltip ?? ''), 'agents only: the status bar warns that a project is not trusted', JSON.stringify(statusBar))
      focusedId = 'ws-agent'
      const trustedText = String(await commands.get('trustWorkspace')())
      focusedId = 'ws1'
      check(trustedText.includes(realpathSync.native(agentOnly)), 'agents only: "Java: Trust Current Workspace" trusts the focused workspace', trustedText)
      const callers = await ask('callers', 'src/main/java/demo/Greeter.java:7:greet')
      check(/App\.java:10:/.test(callers) && /GreeterTest\.java/.test(callers) && !/lightweight/.test(callers), 'agents only: trusted, the restarted server imports the build (callers in App and the test)', brief(callers, 4))
      const lombokOutline = await ask('outline', 'src/main/java/demo/model/Person.java')
      check(/getName\(\)/.test(lombokOutline) && /setAge\(int\)/.test(lombokOutline), 'agents only: the outline of a file no tab has open lists what Lombok generates', brief(lombokOutline, 8))
      await sleep(600)
      const listed = String(await commands.get('runtimeInfo')())
      check(listed.includes(realpathSync.native(agentOnly)) && statusBar?.tone === 'neutral' && /給 agent 用|for agents/.test(statusBar?.tooltip ?? ''), 'agents only: runtime info and the status bar list the server, marked as for agents', JSON.stringify(statusBar))
      // A person opens a file of it in the Java editor: the server was started with the default
      // capabilities, not the editor's, so it restarts once for the tab, which then works.
      const late = new Tab('agent-only', path.join(agentOnly, 'src/main/java/demo/Greeter.java'))
      // The server was ready, so the tab hears "ready" at once; its initialize then detaches it.
      const first = await late.open().then(
        () => 'opened',
        (error) => error.message,
      )
      const restarted = late.detached
      const lateReady = restarted ? await late.open().then(() => !late.detached, () => false) : false
      check(restarted && lateReady && logs.some((l) => /a tab's client differs/.test(l)) && existsSync(path.join(scratch, 'agent', 'client-capabilities.json')), "agents only: the first tab restarts the agents' server with the editor's capabilities, which are kept", `first open: ${first}, detached: ${restarted}, then ready: ${lateReady}`)
      await late.call('detach')
    }
  }

  // Library source: String from the JDK, through java/classFileContents.
  const stringDef = await app.request('textDocument/definition', app.find('String[] args', 'String', 1))
  const jdt = uris(stringDef.result).find((u) => u?.startsWith('jdt:'))
  check(jdt, 'definition of String → jdt:// URI')
  if (jdt) {
    const { files } = await app.call('classFile', { uris: [jdt] })
    check(files[0]?.text?.includes('class String'), 'classFileContents returns String source', `${files[0]?.text?.length ?? 0} chars`)
  }

  // Read-only queries the tab makes through javaRequest.
  const symbols = await app.javaRequest('workspace/symbol', { query: 'Greet' })
  check(symbols.result?.some((s) => s.name === 'Greeter') && symbols.result?.some((s) => s.name === 'Greeting'), 'workspace/symbol finds Greeter and Greeting')
  const outline = await app.javaRequest('textDocument/documentSymbol', { textDocument: { uri: app.uri } })
  check(outline.result?.find((s) => s.name === 'App')?.children?.some((c) => c.name.startsWith('main')), 'documentSymbol is hierarchical (App › main)')
  // Format on save, changed lines only: the tab asks for the formatting of those lines.
  const ranged = await app.javaRequest('textDocument/rangeFormatting', { textDocument: { uri: app.uri }, range: { start: { line: 0, character: 0 }, end: { line: 3, character: 0 } }, options: { tabSize: 4, insertSpaces: true } }).catch((e) => ({ error: e.message }))
  check(Array.isArray(ranged.result), 'rangeFormatting (format changed lines on save) is allowed', JSON.stringify(ranged).slice(0, 200))
  const calls = await app.javaRequest('textDocument/prepareCallHierarchy', greet)
  check(calls.result?.[0]?.name?.startsWith('greet'), 'prepareCallHierarchy')
  if (calls.result?.[0]) {
    const incoming = await app.javaRequest('callHierarchy/incomingCalls', { item: calls.result[0] })
    check(incoming.result?.some((c) => c.from.name.startsWith('main')), 'incomingCalls: main calls greet')
    const outgoing = await app.javaRequest('callHierarchy/outgoingCalls', { item: calls.result[0] })
    check(Array.isArray(outgoing.result), 'outgoingCalls answers')
  }

  const greeter = new Tab('greeter', file('Greeter.java'))
  await greeter.open()
  const types = await greeter.javaRequest('textDocument/prepareTypeHierarchy', greeter.find('public class Greeter', 'Greeter', 1))
  check(types.result?.[0]?.name === 'Greeter', 'prepareTypeHierarchy')
  if (types.result?.[0]) {
    const supers = await greeter.javaRequest('typeHierarchy/supertypes', { item: types.result[0] })
    check(supers.result?.some((s) => s.name === 'Greeting'), 'supertypes: Greeter implements Greeting')
  }

  // The outline lists what Lombok generates, after the real members (src/worker/lombokOutline.ts).
  {
    const person = new Tab('person', file('model/Person.java'))
    await person.open()
    const symbols = await person.javaRequest('textDocument/documentSymbol', { textDocument: { uri: person.uri } })
    const members = symbols.result?.find((s) => s.name === 'Person')?.children ?? []
    const names = members.map((c) => c.name)
    check(['name', 'age', 'getName()', 'setName(String)', 'getAge()', 'setAge(int)', 'Person()', 'toString()'].every((n) => names.includes(n)) && members.findIndex((c) => c.lombok) === 2, 'outline: Lombok members of @Data Person', names.join(', '))
    // The project view (src/worker/projectTree.ts) and the missing-JDK check.
    const tree = await person.call('projectTree')
    const project = tree.projects?.[0]
    const main = project?.sourceFolders?.find((s) => !s.test)
    check(
      tree.build === 'maven' && project?.javaVersion === '17' && project?.jdkMajor >= 17 && main?.packages.some((p) => p.name === 'demo.model' && p.files.includes('Person.java')) && project?.libraries.some((l) => l.name === 'lombok' && l.group === 'org.projectlombok' && !l.test) && project?.libraries.some((l) => l.test),
      'project view: Java level, packages, libraries with test scope',
      JSON.stringify({ build: tree.build, javaVersion: project?.javaVersion, jdkMajor: project?.jdkMajor, folders: project?.sourceFolders?.map((s) => s.display), libraries: project?.libraries?.map((l) => `${l.name}${l.test ? '(test)' : ''}`) }),
    )
    const reloaded = await person.call('reloadProjects')
    check(reloaded.ok && reloaded.count === 1, 'Reload Projects: asks JDT LS to read the one project again', JSON.stringify(reloaded))
    await sleep(3000)
    const afterReload = await person.javaRequest('textDocument/documentSymbol', { textDocument: { uri: person.uri } })
    check(afterReload.result?.some((s) => s.name === 'Person'), 'Reload Projects: the language server still answers afterwards')
    // A CI workflow on another JDK: said in runtime info, and its command offered in the build menu.
    mkdirSync(path.join(workspace, '.github', 'workflows'), { recursive: true })
    writeFileSync(path.join(workspace, '.github', 'workflows', 'ci.yml'), 'jobs:\n  build:\n    steps:\n      - uses: actions/setup-java@v4\n        with:\n          java-version: 8\n      - run: mvn -B verify\n')
    const info = (await person.call('runtimeInfo')).lines ?? []
    check(info.some((l) => /使用的框架/.test(l) && /Lombok 1\.18/.test(l) && /JUnit 5\+ \S+ \(test\)/.test(l)), 'Runtime info: the frameworks the project is built on', JSON.stringify(info.slice(-3)))
    check(info.some((l) => l === 'CI（.github/workflows/ci.yml）：JDK 8；mvn -B verify') && info.some((l) => /^⚠ 這台用 JDK \d+ 建置，CI 用的是 8/.test(l)), 'Runtime info: what CI runs, and that its JDK differs from this machine\'s', JSON.stringify(info.slice(-2)))
    const buildInfo = await person.call('run', { op: 'buildInfo' })
    check(JSON.stringify(buildInfo.build?.ci) === JSON.stringify([{ goals: '-B verify', file: '.github/workflows/ci.yml' }]), 'Build menu: CI\'s own command offered', JSON.stringify(buildInfo.build?.ci))
    rmSync(path.join(workspace, '.github'), { recursive: true, force: true })
    const jdk = await person.call('jdkCheck')
    check(jdk === null, 'no JDK offer when a JDK for the project exists', JSON.stringify(jdk))
    await person.close()
  }

  // Source actions with client-side prompts.
  const point = new Tab('point', file('model/Point.java'))
  await point.open()
  const classRange = { start: point.find('private int x', 'x').position, end: point.find('private int x', 'x').position }
  const actions = await point.request('textDocument/codeAction', { textDocument: { uri: point.uri }, range: classRange, context: { diagnostics: [], only: ['source'] } })
  const commandsOffered = (actions.result ?? []).map((a) => a.command?.command ?? a.command).filter(Boolean)
  for (const id of ['java.action.generateToStringPrompt', 'java.action.hashCodeEqualsPrompt', 'java.action.generateAccessorsPrompt', 'java.action.generateConstructorsPrompt']) {
    check(commandsOffered.includes(id), `source action offers ${id}`)
  }
  // The tab runs these with the arguments JDT LS put on the code action's command.
  const argumentsOf = (id) => (actions.result ?? []).find((a) => (a.command?.command ?? a.command) === id)?.command?.arguments?.[0]
  const params = argumentsOf('java.action.generateToStringPrompt')
  const toString = await point.javaRequest('java/checkToStringStatus', params)
  const fields = toString.result?.fields?.filter((f) => f.isField) ?? []
  check(fields.length === 3, 'java/checkToStringStatus lists the 3 fields', `${fields.map((f) => f.name)} ${toString.error ?? ''}`)
  const accessors = await point.javaRequest('java/resolveUnimplementedAccessors', argumentsOf('java.action.generateAccessorsPrompt'))
  check(accessors.result?.length === 3, 'java/resolveUnimplementedAccessors', accessors.error ?? '')
  const generated = await point.call('javaEdit', { method: 'java/generateToString', params: JSON.parse(JSON.stringify({ context: params, fields }).split(point.uri).join(point.modelUri)) }).catch((error) => ({ error: error.message }))
  check(generated.keep?.some((e) => e.newText.includes('toString()')), 'java/generateToString edit comes back for the tab')
  const delegates = await greeter.javaRequest('java/checkDelegateMethodsStatus', { textDocument: { uri: greeter.uri }, range: greeter.find('public String greet', 'greet').position && { start: greeter.find('public String greet', 'greet').position, end: greeter.find('public String greet', 'greet').position }, context: { diagnostics: [] } })
  check(delegates.result && Array.isArray(delegates.result.delegateFields), 'java/checkDelegateMethodsStatus answers')

  // Run, debug and test (java-debug and vscode-java-test's server side, loaded as JDT LS bundles).
  const run = (tab, op, extra = {}) => tab.call('run', { op, ...extra }).catch((error) => ({ ok: false, reason: error?.message ?? String(error), error: true }))
  const until = async (what, ms = 90_000) => {
    const start = Date.now()
    while (!what() && Date.now() - start < ms) await sleep(100)
    return !!what()
  }
  const sessionOf = (tab) => tab.run?.session
  const first = await run(app, 'state')
  check(first.state?.available, 'debugger and test runner bundles are loaded', first.reason ?? '')
  const mains = await run(app, 'mains')
  check(mains.mains?.some((m) => m.mainClass === 'demo.App'), 'main class of App.java resolves', JSON.stringify(mains.mains ?? mains.reason))

  const launched = await run(app, 'launch', { debug: false })
  check(launched.ok, 'Run: App launches', launched.reason ?? '')
  await until(() => sessionOf(app)?.state === 'ended')
  check(app.output.includes('Hello, Orca (3)'), 'Run: program output arrives', JSON.stringify(app.output.slice(-200)))

  const printLine = app.text.split(/\r?\n/).findIndex((l) => l.includes('System.out.println')) + 1
  const set = await run(app, 'setBreakpoints', { breakpoints: [{ line: printLine }] })
  check(set.breakpoints?.[0]?.line === printLine, 'breakpoint stored for App.java')
  app.output = ''
  const debugged = await run(app, 'launch', { debug: true })
  check(debugged.ok, 'Debug: App launches', debugged.reason ?? '')
  const stoppedAt = await until(() => sessionOf(app)?.state === 'stopped')
  const stopped = sessionOf(app)?.stopped
  check(stoppedAt && stopped?.frames?.[0]?.line === printLine && stopped.reason === 'breakpoint', 'Debug: stops at the breakpoint', JSON.stringify(stopped?.frames?.[0] ?? sessionOf(app) ?? null))
  check(stopped?.frames?.[0]?.uri?.toLowerCase() === app.modelUri.toLowerCase(), 'Debug: the frame points at App.java', stopped?.frames?.[0]?.uri ?? '')
  check(app.breaks?.some((b) => b.line === printLine && b.verified), 'Debug: the breakpoint is verified')
  if (stopped?.frameId != null) {
    const scopes = await run(app, 'frame', { frameId: stopped.frameId })
    const local = scopes.scopes?.[0]
    const variables = local ? await run(app, 'variables', { reference: local.variablesReference }) : {}
    const person = variables.variables?.find((v) => v.name === 'person')
    check(person && person.variablesReference > 0, 'Debug: local variable person is listed', JSON.stringify(variables.variables?.map((v) => v.name) ?? scopes))
    if (person) {
      const fields = await run(app, 'variables', { reference: person.variablesReference })
      check(fields.variables?.some((v) => v.name === 'name' && v.value.includes('Orca')), 'Debug: person.name is "Orca"', JSON.stringify(fields.variables?.map((v) => `${v.name}=${v.value}`)))
    }
    const evaluated = await run(app, 'evaluate', { expression: 'person.getAge() + 1', context: 'repl' })
    check(evaluated.result === '4', 'Debug: evaluate person.getAge() + 1', evaluated.result ?? evaluated.reason)
    await run(app, 'control', { action: 'next' })
    await until(() => sessionOf(app)?.state === 'stopped' && sessionOf(app).stopped.frames[0]?.line !== printLine, 20_000)
    check(sessionOf(app)?.stopped?.frames?.[0]?.line > printLine, 'Debug: step over moves to the next line', `${sessionOf(app)?.stopped?.frames?.[0]?.line}`)
    check(app.output.includes('Hello, Orca (3)'), 'Debug: output of the stepped line arrives')
    await run(app, 'control', { action: 'continue' })
  }
  check(await until(() => sessionOf(app)?.state === 'ended', 30_000), 'Debug: program ends after continue')
  await run(app, 'setBreakpoints', { breakpoints: [] })

  const greeterTest = new Tab('greeter-test', path.join(workspace, 'src/test/java/demo/GreeterTest.java'))
  await greeterTest.open()
  const found = await run(greeterTest, 'tests')
  const testClass = found.items?.[0]
  check(testClass?.fullName === 'demo.GreeterTest' && testClass.children?.length === 3, 'tests in GreeterTest.java are found', JSON.stringify((found.items ?? []).map((i) => [i.fullName, i.children?.length])))
  if (testClass) {
    const ran = await run(greeterTest, 'test', { debug: false, items: [testClass] })
    check(ran.ok, 'Test: GreeterTest launches', ran.reason ?? '')
    await until(() => sessionOf(greeterTest)?.state === 'ended' && greeterTest.run?.tests && !greeterTest.run.tests.summary.running)
    const summary = greeterTest.run?.tests?.summary
    check(summary?.total === 3 && summary.passed === 2 && summary.skipped === 1 && summary.failed === 0, 'Test: 2 passed, 1 skipped', JSON.stringify(summary ?? null) + greeterTest.output.slice(-300))
    const one = testClass.children.find((c) => c.label.startsWith('greetsByNameAndAge'))
    // The earlier session stays "ended" until the new one replaces it: wait for a new session id.
    const earlier = sessionOf(greeterTest)?.id
    const single = await run(greeterTest, 'test', { debug: false, items: [one] })
    await until(() => single.ok && sessionOf(greeterTest)?.id !== earlier && sessionOf(greeterTest)?.state === 'ended' && greeterTest.run?.tests && !greeterTest.run.tests.summary.running)
    check(greeterTest.run?.tests?.summary?.total === 1 && greeterTest.run.tests.summary.passed === 1, 'Test: a single method runs alone', JSON.stringify(greeterTest.run?.tests?.summary ?? single.reason))
  }
  // Coverage: GreeterTest runs Greeter, so Greeter.java has covered lines; the figure counts main sources only.
  if (testClass) {
    const before = greeterTest.run?.coverage?.version ?? 0
    const covered = await run(greeterTest, 'test', { debug: false, items: [testClass], coverage: true })
    await until(() => (greeterTest.run?.coverage?.version ?? 0) > before || (greeterTest.run?.notice?.error && /涵蓋率/.test(greeterTest.run.notice.text)), 120_000)
    const summary = greeterTest.run?.coverage
    const greeterUri = pathToFileURL(realpathSync.native(file('Greeter.java'))).href
    const lines = (await run(greeterTest, 'coverage', { uri: greeterUri })).lines
    const testLines = (await run(greeterTest, 'coverage', { uri: greeterTest.uri })).lines
    check(covered.ok && summary?.total > 0 && summary.covered > 0 && summary.covered <= summary.total && lines?.covered.length > 0, 'Coverage: Greeter.java lines run by GreeterTest are marked', JSON.stringify({ covered, summary, lines, notice: greeterTest.run?.notice, tail: greeterTest.output.slice(-300) }))
    check(testLines === null, 'Coverage: test sources themselves are not marked', JSON.stringify({ testLines: testLines && { covered: testLines.covered.length, missed: testLines.missed.length } }))
    await run(greeterTest, 'control', { action: 'clearCoverage' })
    await until(() => greeterTest.run?.coverage === null, 5000)
    check(greeterTest.run?.coverage === null, 'Coverage: hiding it clears it for every tab')
  }

  // Test <-> tested class.
  {
    const target = await greeterTest.call('javaCommand', { command: 'vscode.java.test.navigateToTestOrTarget', arguments: [greeterTest.modelUri, false] }).catch((e) => ({ error: String(e) }))
    const items = target?.result?.items ?? []
    check(items.some((i) => i.fullyQualifiedName === 'demo.Greeter' && /Greeter.java$/.test(i.uri)), 'Go to tested class: GreeterTest leads to Greeter', JSON.stringify(target))
  }

  // Repeated runs: the flaky test is named with how often it failed, the steady one is not.
  {
    const flaky = new Tab('flaky-test', path.join(workspace, 'src/test/java/demo/FlakyTest.java'))
    await flaky.open()
    const flakyClass = (await run(flaky, 'tests')).items?.[0]
    // Notices are the project's: wait for this tab's state so an older one is not taken for the result.
    await until(() => flaky.run, 10_000)
    const before = Math.max(flaky.run?.notice?.id ?? 0, greeterTest.run?.notice?.id ?? 0)
    const repeated = flakyClass ? await run(flaky, 'test', { debug: false, items: [flakyClass], repeat: 4 }) : { ok: false, reason: 'no FlakyTest' }
    await until(() => (flaky.run?.notice?.id ?? 0) > before, 180_000)
    // The summary reaches the tab's output a moment after the notice.
    await until(() => /跑了 \d+ 次/.test(flaky.output), 10_000)
    const notice = flaky.run?.notice
    check(repeated.ok && notice?.error && /時好時壞/.test(notice.text) && /sometimes\(\)[^\n]*4 次中失敗 2 次/.test(flaky.output) && !/always\(\)[^\n]*失敗/.test(flaky.output), 'Test: repeated 4 times, the flaky test is found (failed 2 of 4)', JSON.stringify({ repeated, notice, sessions: flaky.run?.sessions, focused: flaky.run?.session && { title: flaky.run.session.title, state: flaky.run.session.state, error: flaky.run.session.error }, tail: flaky.output.slice(-400), greeterTail: greeterTest.output.slice(-300) }))
    await flaky.close()
  }
  const failing = new Tab('failing-test', path.join(workspace, 'src/test/java/demo/FailingTest.java'))
  await failing.open()
  const failingClass = (await run(failing, 'tests')).items?.[0]
  if (check(failingClass, 'tests in FailingTest.java are found')) {
    const ran = await run(failing, 'test', { debug: false, items: [failingClass] })
    await until(() => ran.ok && sessionOf(failing)?.state === 'ended' && !failing.run.tests.summary.running)
    const nodes = (await run(failing, 'results')).nodes ?? []
    const failed = nodes.find((n) => n.state === 'failed')
    check(failed?.method === 'wrongGreeting' && failed.expected?.includes('Hi') && failed.actual?.includes('Hello') && /FailingTest\.java:\d+/.test(failed.trace ?? ''), 'Test: a failure reports expected, actual and a trace', JSON.stringify(failed ?? nodes).slice(0, 400))
  }
  await failing.close()
  await greeterTest.close()

  // Debugger features beyond a plain breakpoint: a condition, more than one thread, exceptions.
  {
    const loopsFile = file('Loops.java')
    writeFileSync(
      loopsFile,
      [
        'package demo;',
        '',
        'public class Loops {',
        '    public static void main(String[] args) throws Exception {',
        '        Thread worker = new Thread(() -> {',
        '            try {',
        '                Thread.sleep(60000);',
        '            } catch (InterruptedException e) {',
        '                return;',
        '            }',
        '        }, "orca-worker");',
        '        worker.setDaemon(true);',
        '        worker.start();',
        '        int total = 0;',
        '        for (int i = 0; i < 10; i++) {',
        '            total += i;',
        '        }',
        '        try {',
        '            Integer.parseInt("nope");',
        '        } catch (NumberFormatException e) {',
        '            total++;',
        '        }',
        '        System.out.println("total " + total);',
        '        throw new IllegalStateException("boom");',
        '    }',
        '}',
        '',
      ].join('\n'),
    )
    await sleep(1500)
    const loops = new Tab('loops', loopsFile)
    await loops.open()
    const lineOf = (text) => loops.text.split(/\r?\n/).findIndex((l) => l.includes(text)) + 1
    const sumLine = lineOf('total += i;')
    const frameIn = (name) => sessionOf(loops)?.stopped?.frames?.find((f) => (f.uri ?? '').toLowerCase().endsWith(name.toLowerCase()))

    await run(loops, 'setBreakpoints', { breakpoints: [{ line: sumLine, condition: 'i == 7' }] })
    const started = await run(loops, 'launch', { debug: true })
    check(started.ok, 'Debug: Loops launches', started.reason ?? '')
    const hit = await until(() => sessionOf(loops)?.state === 'stopped', 60_000)
    const iValue = hit ? await run(loops, 'evaluate', { expression: 'i', context: 'repl' }) : {}
    check(hit && sessionOf(loops).stopped.frames[0]?.line === sumLine && iValue.result === '7', 'Debug: a conditional breakpoint stops only when its condition holds (i == 7)', `${JSON.stringify(sessionOf(loops)?.stopped?.frames?.[0] ?? sessionOf(loops))} i=${iValue.result ?? iValue.reason}`)

    const threads = sessionOf(loops)?.threads ?? []
    const worker = threads.find((t) => t.name.includes('orca-worker'))
    check(worker && threads.some((t) => t.name.includes('main')), 'Debug: both threads are listed', JSON.stringify(threads.map((t) => t.name)))
    if (worker) {
      const mainThread = sessionOf(loops).stopped.threadId
      await run(loops, 'thread', { threadId: worker.id })
      await until(() => sessionOf(loops)?.stopped?.threadId === worker.id && sessionOf(loops).stopped.frames.length > 0, 10_000)
      const frames = sessionOf(loops)?.stopped?.frames ?? []
      check(sessionOf(loops)?.stopped?.threadId === worker.id && frames.some((f) => /sleep/i.test(f.name)) && frames.some((f) => /lambda/.test(f.name)), 'Debug: selecting a running thread pauses it and shows its call stack', JSON.stringify(frames.map((f) => f.name)))
      await run(loops, 'thread', { threadId: mainThread })
      await until(() => sessionOf(loops)?.stopped?.threadId === mainThread, 10_000)
    }

    // Caught and uncaught exceptions, with the conditional breakpoint out of the way.
    await run(loops, 'setBreakpoints', { breakpoints: [] })
    const filtered = await run(loops, 'exceptionBreakpoints', { filters: ['caught', 'uncaught'] })
    check(filtered.ok, 'Debug: exception breakpoints are accepted', filtered.reason ?? '')
    await run(loops, 'control', { action: 'continue' })
    const caught = await until(() => sessionOf(loops)?.state === 'stopped' && sessionOf(loops).stopped.reason === 'exception', 30_000)
    check(caught && frameIn('Loops.java')?.line === lineOf('Integer.parseInt'), 'Debug: stops where a caught exception is thrown', JSON.stringify({ reason: sessionOf(loops)?.stopped?.reason, text: sessionOf(loops)?.stopped?.text ?? sessionOf(loops)?.stopped?.description, frame: frameIn('Loops.java') ?? null }))
    await run(loops, 'exceptionBreakpoints', { filters: ['uncaught'] })
    await run(loops, 'control', { action: 'continue' })
    const uncaught = await until(() => sessionOf(loops)?.state === 'stopped' && frameIn('Loops.java')?.line === lineOf('throw new IllegalStateException'), 30_000)
    check(uncaught && sessionOf(loops).stopped.reason === 'exception', 'Debug: stops at an uncaught exception', JSON.stringify({ state: sessionOf(loops)?.state, reason: sessionOf(loops)?.stopped?.reason, frame: frameIn('Loops.java') ?? null }))
    check(loops.output.includes('total 46'), 'Debug: output before the exception is there', JSON.stringify(loops.output.slice(-120)))
    await run(loops, 'control', { action: 'continue' })
    check(await until(() => sessionOf(loops)?.state === 'ended', 30_000), 'Debug: the program ends after the uncaught exception')
    await run(loops, 'exceptionBreakpoints', { filters: [] })
    await loops.close()
    rmSync(loopsFile)
    await sleep(1000)
  }

  // launch.json, remembered arguments, hit counts, attach (src/worker/launchConfig.ts).
  {
    const envFile = file('EnvCheck.java')
    writeFileSync(
      envFile,
      [
        'package demo;',
        '',
        'public class EnvCheck {',
        '    public static void main(String[] args) throws Exception {',
        '        System.out.println("args=" + String.join("|", args));',
        '        System.out.println("prop=" + System.getProperty("orca.mode"));',
        '        System.out.println("env=" + System.getenv("ORCA_TEST") + "," + System.getenv("ORCA_FROM_FILE"));',
        '        System.out.println("cwd=" + new java.io.File(".").getCanonicalFile().getName());',
        '        int count = 0;',
        '        for (int i = 0; i < 5; i++) {',
        '            count += i;',
        '        }',
        '        System.out.println("count=" + count);',
        '    }',
        '}',
        '',
      ].join('\n'),
    )
    mkdirSync(path.join(workspace, '.vscode'), { recursive: true })
    mkdirSync(path.join(workspace, 'rundir'), { recursive: true })
    writeFileSync(path.join(workspace, '.env.local'), 'ORCA_FROM_FILE=file\n')
    writeFileSync(
      path.join(workspace, '.vscode', 'launch.json'),
      JSON.stringify({
        configurations: [
          { type: 'java', name: 'Env check', request: 'launch', mainClass: 'demo.EnvCheck', args: ['one', 'two words'], vmArgs: '-Dorca.mode=dev', env: { ORCA_TEST: 'yes' }, envFile: '${workspaceFolder}/.env.local', cwd: '${workspaceFolder}/rundir', javaExec: '/not/used' },
        ],
      }),
    )
    await sleep(1500)
    const envTab = new Tab('envcheck', envFile)
    await envTab.open()
    const listed = await run(envTab, 'configs')
    check(listed.configs?.length === 1 && listed.configs[0].name === 'Env check', 'launch.json: the Java configuration is listed', JSON.stringify(listed))
    envTab.output = ''
    const configured = await run(envTab, 'runConfig', { index: 0, name: 'Env check', debug: false })
    check(configured.ok && configured.ignored?.includes('javaExec'), 'launch.json: launches, and says javaExec is not used', JSON.stringify(configured))
    await until(() => sessionOf(envTab)?.state === 'ended', 60_000)
    const out = envTab.output
    check(out.includes('args=one|two words') && out.includes('prop=dev') && out.includes('env=yes,file') && out.includes('cwd=rundir'), 'launch.json: args, vmArgs, env, envFile and cwd reach the program', JSON.stringify(out.slice(-400)))

    await run(envTab, 'runArgs', { mainClass: 'demo.EnvCheck', set: true, args: 'remembered "x y"', vmArgs: '-Dorca.mode=again' })
    envTab.output = ''
    const previous = sessionOf(envTab)?.id
    const rerun = await run(envTab, 'launch', { debug: false })
    await until(() => sessionOf(envTab)?.id !== previous && sessionOf(envTab)?.state === 'ended', 60_000)
    if (!rerun.ok) console.log('  launch:', JSON.stringify(rerun))
    check(envTab.output.includes('args=remembered|x y') && envTab.output.includes('prop=again'), 'Run with arguments: remembered for the class, and printed first', JSON.stringify(envTab.output.slice(0, 300)))
    await run(envTab, 'runArgs', { mainClass: 'demo.EnvCheck', set: true, args: '', vmArgs: '' })

    const countLine = envTab.text.split(/\r?\n/).findIndex((l) => l.includes('count += i;')) + 1
    await run(envTab, 'setBreakpoints', { breakpoints: [{ line: countLine, hitCondition: '3' }] })
    await run(envTab, 'launch', { debug: true })
    const hit3 = await until(() => sessionOf(envTab)?.state === 'stopped', 60_000)
    const iAt = hit3 ? await run(envTab, 'evaluate', { expression: 'i', context: 'repl' }) : {}
    check(hit3 && iAt.result === '2', 'Debug: a hit count stops on the 3rd pass (i == 2)', `i=${iAt.result ?? iAt.reason}`)
    await run(envTab, 'control', { action: 'stop' })
    await until(() => sessionOf(envTab)?.state === 'ended', 20_000)

    // Two programs at once: a long-running one keeps running while another starts and ends.
    {
      const waiterFile = file('Waiter.java')
      writeFileSync(waiterFile, 'package demo;\n\npublic class Waiter {\n    public static void main(String[] args) throws Exception {\n        System.out.println("waiting");\n        Thread.sleep(120000);\n    }\n}\n')
      await sleep(1500)
      const waiterTab = new Tab('waiter', waiterFile)
      await waiterTab.open()
      const waiting = await run(waiterTab, 'launch', { debug: false })
      await until(() => waiterTab.output.includes('waiting'), 60_000)
      check(waiting.ok && waiterTab.output.includes('waiting'), 'Sessions: a long-running program starts', JSON.stringify(waiting) + waiterTab.output.slice(-200))
      const waiterId = sessionOf(waiterTab)?.id
      const before = sessionOf(envTab)?.id
      await run(envTab, 'launch', { debug: false })
      await until(() => sessionOf(envTab)?.id !== before && sessionOf(envTab)?.id !== waiterId && sessionOf(envTab)?.state === 'ended', 60_000)
      const kept = envTab.run?.sessions ?? []
      check(kept.some((x) => x.id === waiterId && x.state === 'running') && sessionOf(envTab)?.title === 'EnvCheck', 'Sessions: a second program runs while the first keeps running', JSON.stringify(kept))
      await run(envTab, 'focus', { id: waiterId })
      await until(() => sessionOf(envTab)?.id === waiterId, 10_000)
      check(sessionOf(envTab)?.id === waiterId && envTab.output.includes('waiting') && !envTab.output.includes('count='), 'Sessions: focusing one shows its own output', JSON.stringify(envTab.output.slice(0, 200)))
      await run(waiterTab, 'launch', { debug: false, force: true })
      await until(() => (waiterTab.run?.sessions ?? []).some((x) => x.title === 'Waiter' && x.id !== waiterId && x.state === 'running'), 60_000)
      const waiters = (waiterTab.run?.sessions ?? []).filter((x) => x.title === 'Waiter')
      check(waiters.filter((x) => x.state !== 'ended').length === 1 && waiters.find((x) => x.id === waiterId)?.state === 'ended', 'Sessions: starting the same program again replaces its earlier session', JSON.stringify(waiters))
      await run(waiterTab, 'control', { action: 'stopAll' })
      check(await until(() => (waiterTab.run?.sessions ?? []).every((x) => x.state === 'ended'), 20_000), 'Sessions: stop all ends every program', JSON.stringify(waiterTab.run?.sessions ?? []))
      await waiterTab.close()
      rmSync(waiterFile)
    }

    // Hot code replace: a saved change to a method body reaches the debugged program without a restart.
    {
      const tickerFile = file('Ticker.java')
      const source = (word) => `package demo;\n\npublic class Ticker {\n    static String word() {\n        return "${word}";\n    }\n\n    public static void main(String[] args) throws Exception {\n        for (int i = 0; i < 600; i++) {\n            System.out.println("tick " + word());\n            Thread.sleep(100);\n        }\n    }\n}\n`
      writeFileSync(tickerFile, source('before'))
      await sleep(1500)
      const ticker = new Tab('ticker', tickerFile)
      await ticker.open()
      const started = await run(ticker, 'launch', { debug: true })
      await until(() => ticker.output.includes('tick before'), 60_000)
      check(started.ok && ticker.output.includes('tick before'), 'Hot code replace: the program runs under Debug', JSON.stringify(started) + ticker.output.slice(-200))
      const notices = []
      const seen = ticker.run?.notice?.id ?? 0
      const watch = setInterval(() => {
        const n = ticker.run?.notice
        if (n && n.id > seen && !notices.some((x) => x.id === n.id)) notices.push(n)
      }, 50)
      const tickerClass = path.join(workspace, 'target', 'classes', 'demo', 'Ticker.class')
      const classBefore = existsSync(tickerClass) ? statSync(tickerClass).mtimeMs : null
      const logsBefore = logs.length
      ticker.text = source('after')
      writeFileSync(tickerFile, ticker.text)
      ticker.notify('textDocument/didChange', { textDocument: { uri: ticker.uri, version: ++ticker.version }, contentChanges: [{ text: ticker.text }] })
      // Like Orca's save: the file is written to disk (no didSave); the worker sees it change.
      const replaced = await until(() => ticker.output.includes('tick after') && notices.length > 0, 30_000)
      clearInterval(watch)
      const classAfter = existsSync(tickerClass) ? statSync(tickerClass).mtimeMs : null
      check(ticker.output.includes('tick after') && sessionOf(ticker)?.state === 'running', 'Hot code replace: the saved change runs without a restart', JSON.stringify({ replaced, notices, classBefore, classAfter, logs: logs.slice(logsBefore).filter((l) => /run\]|didChangeWatched|didSave|build/i.test(l)).slice(0, 20), tail: ticker.output.slice(-120) }))
      check(notices.some((n) => !n.error && n.text.includes('Ticker')), 'Hot code replace: the tabs are told which classes changed', JSON.stringify(notices))
      await run(ticker, 'control', { action: 'stop' })
      await until(() => sessionOf(ticker)?.state === 'ended', 20_000)
      await ticker.close()
      rmSync(tickerFile)
    }

    // Attach to a JVM that waits for a debugger (suspend=y), with a breakpoint already set.
    const java = findJava()
    const classes = path.join(workspace, 'target', 'classes')
    if (!java || !existsSync(path.join(classes, 'demo', 'EnvCheck.class'))) {
      check(false, 'Attach: a java executable and the compiled class', `${java} ${classes}`)
    } else {
      const port = await freePort()
      const { spawn } = await import('node:child_process')
      const debuggee = spawn(java, [`-agentlib:jdwp=transport=dt_socket,server=y,suspend=y,address=127.0.0.1:${port}`, '-cp', classes, 'demo.EnvCheck'], { stdio: ['ignore', 'pipe', 'pipe'] })
      let debuggeeOut = ''
      debuggee.stdout.on('data', (d) => (debuggeeOut += d))
      try {
        await until(() => /Listening/.test(debuggeeOut), 15_000)
        await run(envTab, 'setBreakpoints', { breakpoints: [{ line: countLine }] })
        const attached = await run(envTab, 'attach', { hostName: '127.0.0.1', port })
        check(attached.ok, 'Attach: connects', JSON.stringify(attached))
        const stoppedThere = await until(() => sessionOf(envTab)?.state === 'stopped', 30_000)
        check(stoppedThere && sessionOf(envTab)?.attached && sessionOf(envTab).stopped.frames[0]?.line === countLine, 'Attach: stops at a breakpoint in the attached JVM', JSON.stringify(sessionOf(envTab)?.stopped?.frames?.[0] ?? sessionOf(envTab) ?? null))
        await run(envTab, 'setBreakpoints', { breakpoints: [] })
        await run(envTab, 'control', { action: 'stop' })
        const exited = await new Promise((resolve) => {
          if (debuggee.exitCode !== null) return resolve(true)
          debuggee.once('exit', () => resolve(true))
          setTimeout(() => resolve(false), 15_000)
        })
        check(exited && debuggeeOut.includes('count=10'), 'Attach: stopping detaches and the program runs on to its end', JSON.stringify(debuggeeOut.slice(-200)))
      } finally {
        debuggee.kill()
      }
    }
    await envTab.close()
    rmSync(envFile)
    rmSync(path.join(workspace, '.vscode', 'launch.json'))
    await sleep(1000)
  }

  // Every test of the project in one run (the two fixture classes plus the failing one).
  {
    const projects = (await run(app, 'projects')).items ?? []
    check(projects.length === 1, 'Test: the project is found as one test root', JSON.stringify(projects.map((p) => p.label ?? p.fullName)))
    if (projects.length) {
      const earlier = sessionOf(app)?.id
      const all = await run(app, 'test', { debug: false, items: projects })
      await until(() => all.ok && sessionOf(app)?.id !== earlier && sessionOf(app)?.state === 'ended' && app.run?.tests && !app.run.tests.summary.running, 120_000)
      const summary = app.run?.tests?.summary
      check(all.ok && summary?.total === 6 && summary.passed === 4 && summary.failed === 1 && summary.skipped === 1, 'Test: running the whole project runs every class', JSON.stringify(summary ?? all.reason ?? null))
    }
  }

  // Renaming a class renames its file and updates the classes that use it.
  {
    const oldFile = file('Renamee.java')
    const userFile = file('UsesRenamee.java')
    writeFileSync(oldFile, 'package demo;\n\npublic class Renamee {\n    public int value() {\n        return 1;\n    }\n}\n')
    writeFileSync(userFile, 'package demo;\n\npublic class UsesRenamee {\n    int read() {\n        return new Renamee().value();\n    }\n}\n')
    await sleep(1500)
    const renamee = new Tab('renamee', oldFile)
    await renamee.open()
    const answer = await renamee.request('textDocument/rename', { ...renamee.find('public class Renamee', 'Renamee', 1), newName: 'Renamed' })
    await sleep(1500)
    const newFile = file('Renamed.java')
    check(!answer.error, 'rename class: the server answers', answer.error?.message ?? '')
    check(existsSync(newFile) && !existsSync(oldFile), 'rename class: the file is renamed on disk', `Renamed.java ${existsSync(newFile)}, Renamee.java ${existsSync(oldFile)}`)
    check(readFileSync(userFile, 'utf8').includes('new Renamed().value()'), 'rename class: the class that uses it is updated on disk', readFileSync(userFile, 'utf8').split('\n')[4])
    const declared = existsSync(newFile) ? readFileSync(newFile, 'utf8') : ''
    const inTab = JSON.stringify([answer.result ?? null, renamee.applied]).includes('Renamed')
    check(declared.includes('class Renamed') || inTab, 'rename class: the declaration is changed (on disk or as an edit for its tab)', declared.split('\n')[2] ?? '')
    await renamee.close().catch(() => {})
    for (const f of [oldFile, newFile, userFile]) rmSync(f, { force: true })
    await sleep(1500)
  }

  // Refactorings with client-side dialogs: what the code action menu offers, then the
  // requests the tab makes after the person has chosen.
  const inModel = (tab, value) => JSON.parse(JSON.stringify(value).split(tab.uri).join(tab.modelUri))
  const refactorAt = async (tab, where) => {
    const result = await tab.request('textDocument/codeAction', { textDocument: { uri: tab.uri }, range: { start: where.position, end: where.position }, context: { diagnostics: [], only: ['refactor'] } })
    return (result.result ?? []).filter((a) => (a.command?.command ?? a.command) === 'java.action.applyRefactoringCommand').map((a) => a.command.arguments)
  }
  const onMethod = await refactorAt(greeter, greeter.find('public String greet', 'greet', 1))
  const onClass = await refactorAt(greeter, greeter.find('public class Greeter', 'Greeter', 1))
  const signatureArgsOffered = onMethod.find((a) => a[0] === 'changeSignature')
  const offered = [...onMethod, ...onClass].map((a) => a[0])
  check(!!signatureArgsOffered, 'refactor menu offers changeSignature')
  for (const kind of ['moveInstanceMethod', 'extractInterface', 'moveFile']) check(offered.includes(kind), `refactor menu offers ${kind}`, offered.join(' '))

  // Change Signature on a method that is not an override (JDT refuses those): App.main.
  const signatureArgs = (await refactorAt(app, app.find('public static void main', 'main', 1))).find((a) => a[0] === 'changeSignature')
  if (signatureArgs) {
    const signature = await app.javaRequest('java/getChangeSignatureInfo', signatureArgs[1])
    const info = signature.result
    check(info?.methodName === 'main' && info?.parameters?.[0]?.name === 'args', 'java/getChangeSignatureInfo describes main(String[] args)', signature.error ?? JSON.stringify(info ?? null).slice(0, 300))
    if (info?.methodIdentifier) {
      const parameters = [...info.parameters, { type: 'int', name: 'times', defaultValue: '1', originalIndex: -1 }]
      const changed = await app
        .call('javaEdit', {
          method: 'java/getRefactorEdit',
          editField: 'edit',
          params: inModel(app, { command: 'changeSignature', context: signatureArgs[1], options: { tabSize: 4, insertSpaces: true }, commandArguments: [info.methodIdentifier, false, 'start', info.modifier, info.returnType, parameters, info.exceptions, false] }),
        })
        .catch((error) => ({ error: error.message }))
      check(changed.keep?.some((e) => /start|int times/.test(e.newText)), 'Change Signature: edit renames main to start and adds a parameter', changed.error ?? changed.rest?.errorMessage ?? JSON.stringify(changed.keep ?? null).slice(0, 200))
    }
  }
  const moveMethodArgs = onMethod.find((a) => a[0] === 'moveInstanceMethod')
  if (moveMethodArgs) {
    const destinations = await greeter.javaRequest('java/getMoveDestinations', { moveKind: 'moveInstanceMethod', sourceUris: [greeter.modelUri], params: moveMethodArgs[1] })
    check(destinations.result?.destinations?.some((d) => d.name === 'person'), 'java/getMoveDestinations: greet can move to its Person parameter', destinations.error ?? JSON.stringify(destinations.result ?? null).slice(0, 200))
  }
  const interfaceArgs = onClass.find((a) => a[0] === 'extractInterface')
  if (interfaceArgs) {
    const status = await greeter.javaRequest('java/checkExtractInterfaceStatus', interfaceArgs[1])
    const members = status.result?.members ?? []
    const packages = status.result?.destinationResponse?.destinations ?? []
    check(members.some((m) => m.name === 'greet') && packages.length > 0, 'java/checkExtractInterfaceStatus lists greet() and target packages', status.error ?? '')
    const target = packages.find((p) => p.isParentOfSelectedFile) ?? packages[0]
    const extracted = await greeter
      .call('javaEdit', {
        method: 'java/getRefactorEdit',
        editField: 'edit',
        params: inModel(greeter, { command: 'extractInterface', context: interfaceArgs[1], options: { tabSize: 4, insertSpaces: true }, commandArguments: [members.map((m) => m.handleIdentifier), 'Welcomer', target] }),
      })
      .catch((error) => ({ error: error.message }))
    await sleep(300)
    check(existsSync(file('Welcomer.java')) && /interface Welcomer/.test(readFileSync(file('Welcomer.java'), 'utf8')), 'Extract Interface: Welcomer.java created on disk', extracted.error ?? extracted.rest?.errorMessage ?? '')
    check(extracted.keep?.some((e) => e.newText.includes('Welcomer')), 'Extract Interface: Greeter gets "implements Welcomer" in its tab')
  }

  // Move a file to another package: the file moves and its users' imports follow.
  const moveFileArgs = onClass.find((a) => a[0] === 'moveFile')
  const pointUri = pathToFileURL(file('model/Point.java')).href
  const moveTargets = await point.javaRequest('java/getMoveDestinations', { moveKind: 'moveResource', sourceUris: [point.modelUri], params: null })
  const demoPackage = moveTargets.result?.destinations?.find((d) => d.displayName === 'demo')
  check(moveFileArgs && demoPackage, 'java/getMoveDestinations lists package demo for Point.java', moveTargets.error ?? JSON.stringify((moveTargets.result?.destinations ?? []).map((d) => d.displayName)))
  if (demoPackage) {
    const moved = await point.call('javaEdit', { method: 'java/move', editField: 'edit', params: { moveKind: 'moveResource', sourceUris: [point.modelUri], params: null, destination: demoPackage, updateReferences: true } }).catch((error) => ({ error: error.message }))
    await sleep(500)
    check(existsSync(file('Point.java')) && !existsSync(file('model/Point.java')), 'Move: Point.java is now in package demo', moved.error ?? moved.rest?.errorMessage ?? pointUri)
    check(existsSync(file('Point.java')) && /^package demo;/m.test(readFileSync(file('Point.java'), 'utf8')), 'Move: its package declaration was updated')
  }

  // Code Lens: off by default, on through the plugin setting without a restart.
  const lensBefore = await greeter.request('textDocument/codeLens', { textDocument: { uri: greeter.uri } })
  check((lensBefore.result ?? []).length === 0, 'Code Lens is off by default')
  settings.referencesCodeLens = true
  settingsListener()
  let lenses = []
  for (let i = 0; i < 20 && !lenses.length; i++) {
    await sleep(500)
    lenses = (await greeter.request('textDocument/codeLens', { textDocument: { uri: greeter.uri } })).result ?? []
  }
  check(lenses.length > 0, 'Code Lens: references setting applies without a restart', `${lenses.length} lenses`)
  if (lenses.length) {
    const resolved = await greeter.request('codeLens/resolve', lenses[0])
    check(resolved.result?.command?.command === 'java.show.references', 'Code Lens resolves to java.show.references', resolved.result?.command?.title ?? resolved.error?.message ?? '')
  }
  check(!greeter.detached, 'the Code Lens setting did not restart the server')

  // The project's own .vscode/settings.json: java.* applies, machine-specific keys are refused.
  mkdirSync(path.join(workspace, '.vscode'), { recursive: true })
  writeFileSync(path.join(workspace, '.vscode', 'settings.json'), '{\n  // shared by the team\n  "java.inlayHints.parameterNames.enabled": "all",\n  "java.jdt.ls.vmargs": "-Xmx9g",\n  "editor.tabSize": 2,\n}\n')
  let projectLine = null
  for (let i = 0; i < 20 && !projectLine; i++) {
    await sleep(500)
    projectLine = (await greeter.call('runtimeInfo')).lines.find((l) => l.startsWith('專案設定')) ?? null
  }
  const infoLines = (await greeter.call('runtimeInfo')).lines
  check(projectLine?.includes('1 項'), '.vscode/settings.json: java.* settings are picked up when the file appears', projectLine ?? infoLines.join(' | '))
  check(infoLines.some((l) => l.includes('java.jdt.ls.vmargs')), '.vscode/settings.json: java.jdt.ls.vmargs is refused and reported')

  // Rename across files: Greeting.greet is implemented in Greeter and called from App.
  const renamePos = app.find('new Greeter().greet', 'greet(', 1)
  const renamed = await app.request('textDocument/rename', { ...renamePos, newName: 'welcome' })
  await sleep(500)
  const greeterText = readFileSync(file('Greeter.java'), 'utf8')
  const greetingText = readFileSync(file('Greeting.java'), 'utf8')
  check(!renamed.error && JSON.stringify(renamed.result ?? '').includes('welcome'), 'rename: the asking tab gets its own edit', renamed.error?.message ?? '')
  check(/welcome\(/.test(greetingText), 'rename: closed file (Greeting.java) written on disk')
  check(JSON.stringify(greeter.applied).includes('welcome') && !/welcome\(/.test(greeterText), 'rename: open file (Greeter.java) edited in its tab, not on disk')

  // Restart: every tab of the project is told to reattach, and a new server comes up.
  const restartAt = Date.now()
  const restarted = await app.call('restart', { clean: false })
  check(restarted.ok, 'restart handler')
  await sleep(300)
  check(app.detached && greeter.detached && point.detached, 'all tabs of the project detached')
  const app2 = new Tab('app', file('App.java'))
  const again = await app2.open()
  check(true, `server ready again ${((Date.now() - restartAt) / 1000).toFixed(1)}s after restart (${(again / 1000).toFixed(1)}s from reattach)`)

  // Clean: same, and the workspace is rebuilt from scratch.
  const cleaned = await app2.call('restart', { clean: true })
  check(cleaned.ok, 'clean handler', cleaned.reason ?? '')
  const app3 = new Tab('app', file('App.java'))
  const afterClean = await app3.open()
  check(true, `server ready after clean in ${(afterClean / 1000).toFixed(1)}s`)

  // Settings change that alters the launch (heap) restarts; Orca command lists the runtime.
  settings.maxHeap = '1536m'
  settingsListener()
  const t2 = Date.now()
  while (!app3.detached && Date.now() - t2 < 20_000) await sleep(200)
  check(app3.detached, 'changing the heap setting restarts the server')
  const app4 = new Tab('app', file('App.java'))
  await app4.open()
  const infoText = await commands.get('runtimeInfo')()
  check(String(infoText).includes('1536m'), 'Orca command "Java: Show Runtime Info" reflects the new heap')

  // Three worktrees of the same project open at once (an agent in each): every one gets its own
  // language server and its own index, and answers from its own files.
  {
    const trees = ['wt-a', 'wt-b'].map((name) => path.join(scratch, name))
    for (const tree of trees) {
      cpSync(path.resolve('test', 'fixtures', 'sample-maven'), tree, { recursive: true, filter: (source) => !/[\\/]target([\\/]|$)/.test(source) })
      extraWorkspaces.push({ id: path.basename(tree), kind: 'worktree', name: path.basename(tree), path: tree, branch: path.basename(tree), hostId: 'local' })
      trustFolder(tree)
    }
    // One of them differs, as a worktree with an agent's change would.
    const changedFile = path.join(trees[1], 'src/main/java/demo/Greeter.java')
    writeFileSync(changedFile, readFileSync(changedFile, 'utf8').replace('public class Greeter implements Greeting {', 'public class Greeter implements Greeting {\n    public int onlyInThisWorktree() {\n        return 2;\n    }\n'))
    const t0 = Date.now()
    const tabs = trees.map((tree, i) => new Tab(`tree-${i}`, path.join(tree, 'src/main/java/demo/App.java')))
    const ready = await Promise.all(tabs.map((tab) => tab.open().then(() => true, (error) => String(error?.message ?? error))))
    check(ready.every((r) => r === true), `worktrees: two more servers start side by side (${((Date.now() - t0) / 1000).toFixed(1)}s)`, ready.join(' | '))
    if (ready.every((r) => r === true)) {
      const places = await Promise.all([app4, ...tabs].map(async (tab) => (await tab.call('runtimeInfo')).lines.find((l) => l.includes('工作資料')) ?? ''))
      check(new Set(places).size === 3 && places.every(Boolean), 'worktrees: each has its own JDT LS workspace', places.join(' | '))
      for (const [i, tab] of tabs.entries()) {
        const target = uris((await tab.request('textDocument/definition', tab.find('new Greeter()', 'Greeter', 1))).result)
        check(target.length === 1 && decodeURIComponent(target[0]).toLowerCase().includes(path.basename(trees[i])), `worktrees: ${path.basename(trees[i])} resolves into its own files`, target.join(', '))
      }
      const completions = async (tab) => {
        const lines = tab.text.split(/\r?\n/)
        const line = lines.findIndex((l) => l.includes('System.out'))
        tab.notify('textDocument/didChange', { textDocument: { uri: tab.uri, version: ++tab.version }, contentChanges: [{ text: [...lines.slice(0, line), '        new Greeter().', ...lines.slice(line)].join('\n') }] })
        const answer = await tab.request('textDocument/completion', tab.at(line, 22))
        tab.notify('textDocument/didChange', { textDocument: { uri: tab.uri, version: ++tab.version }, contentChanges: [{ text: tab.text }] })
        return (answer.result?.items ?? answer.result ?? []).map((item) => String(item.label))
      }
      const [inA, inB] = await Promise.all(tabs.map(completions))
      check(inB.some((l) => l.startsWith('onlyInThisWorktree')) && !inA.some((l) => l.startsWith('onlyInThisWorktree')), 'worktrees: a change in one worktree is not seen in the other', `a: ${inA.length} items, b: ${inB.filter((l) => l.startsWith('only')).join(',')}`)
    }
    for (const tab of tabs) await tab.close().catch(() => {})
  }

  // An agent works on the project from a terminal: files change on disk, nothing goes through the
  // editor. What the person sees (the open tab's markers, the project problems) has to follow.
  {
    const problemsOf = async (name) => ((await app4.call('problems')).files ?? []).filter((f) => decodeURIComponent(f.uri).toLowerCase().endsWith(name.toLowerCase())).flatMap((f) => f.diagnostics.filter((d) => d.severity === 1).map((d) => d.message))
    const until = async (probe, ms = 30_000) => {
      const t0 = Date.now()
      let last
      while (Date.now() - t0 < ms) {
        last = await probe()
        if (last.ok) return { ...last, ms: Date.now() - t0 }
        await sleep(300)
      }
      return { ...last, ms: Date.now() - t0 }
    }
    // The rename check above wrote Greeting.java to disk and left the other two files edited in
    // their tabs only; an agent sees what is on disk, so put the disk back in one piece first.
    const sources = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(path.join(dir, e.name)) : e.name.endsWith('.java') ? [path.join(dir, e.name)] : []))
    for (const source of sources(path.join(workspace, 'src'))) {
      const text = readFileSync(source, 'utf8')
      if (text.includes('welcome(')) writeFileSync(source, text.split('welcome(').join('greet('))
    }
    // The tab on App.java shows what is on disk now, as Orca would after an outside change.
    app4.text = readFileSync(file('App.java'), 'utf8')
    app4.notify('textDocument/didChange', { textDocument: { uri: app4.uri, version: ++app4.version }, contentChanges: [{ text: app4.text }] })
    await sleep(2000)
    const tabErrors = () => (app4.diagnostics ?? []).filter((d) => (d.severity ?? 1) === 1).map((d) => d.message)
    const settle = await until(async () => ({ ok: tabErrors().length === 0 && (await problemsOf('.java')).length === 0 }), 40_000)
    check(settle.ok, 'agent edits: the project starts without errors', `${tabErrors().join('; ')} ${(await problemsOf('.java')).join('; ')}`)

    // 1. A method's signature changes on disk; the caller, open in a tab, is not updated.
    const greeterFile = file('Greeter.java')
    const greeterBefore = readFileSync(greeterFile, 'utf8')
    const changed = greeterBefore.replace('public class Greeter implements Greeting {', 'public class Greeter implements Greeting {\n    public Greeter(String prefix) {\n    }\n')
    check(changed !== greeterBefore, 'agent edits: the fixture has the class the agent changes')
    writeFileSync(greeterFile, changed)
    const caller = await until(async () => ({ ok: tabErrors().length > 0, text: tabErrors().join('; ') }))
    check(caller.ok, `agent edits: a constructor changed on disk marks the caller in its open tab (${(caller.ms / 1000).toFixed(1)}s)`, caller.text)
    const listed = await until(async () => ({ ok: (await problemsOf('App.java')).length > 0 }))
    check(listed.ok, 'agent edits: the broken caller is in the project problems')
    writeFileSync(greeterFile, greeterBefore)
    const healed = await until(async () => ({ ok: tabErrors().length === 0 && (await problemsOf('App.java')).length === 0 }))
    check(healed.ok, `agent edits: fixing the file on disk clears the errors (${(healed.ms / 1000).toFixed(1)}s)`, tabErrors().join('; '))

    // 2. A new file that imports a class that does not exist.
    const broken = file('Broken.java')
    writeFileSync(broken, 'package demo;\n\nimport com.nope.Missing;\n\npublic class Broken {\n    Missing missing;\n}\n')
    const missing = await until(async () => ({ ok: (await problemsOf('Broken.java')).length > 0, text: (await problemsOf('Broken.java')).join('; ') }))
    check(missing.ok, `agent edits: a new file with a bad import shows in the project problems (${(missing.ms / 1000).toFixed(1)}s)`, missing.text)

    // 3. The file is moved to another folder without touching its package line.
    mkdirSync(file('util'), { recursive: true })
    const moved = file('util/Broken.java')
    writeFileSync(moved, readFileSync(broken, 'utf8'))
    rmSync(broken)
    const movedSeen = await until(async () => {
      const all = (await app4.call('problems')).files ?? []
      const paths = all.map((f) => decodeURIComponent(f.uri).toLowerCase())
      const now = await problemsOf('util/Broken.java')
      return { ok: now.some((m) => /package/i.test(m)) && !paths.some((p) => p.endsWith('demo/broken.java')), text: `${now.join('; ')} | ${paths.filter((p) => p.includes('broken')).join(', ')}` }
    })
    check(movedSeen.ok, `agent edits: a moved file is reported at its new place, with the wrong package, and not at the old one (${(movedSeen.ms / 1000).toFixed(1)}s)`, movedSeen.text)
    rmSync(moved)
    const gone = await until(async () => ({ ok: (await problemsOf('Broken.java')).length === 0 }))
    check(gone.ok, 'agent edits: a deleted file leaves no problems behind')

    // 4. Syntax newer than the project's Java level (the fixture compiles for 17).
    const modern = file('Modern.java')
    writeFileSync(modern, 'package demo;\n\npublic class Modern {\n    String describe(Object o) {\n        return switch (o) {\n            case String s -> s;\n            default -> "other";\n        };\n    }\n}\n')
    const level = await until(async () => ({ ok: (await problemsOf('Modern.java')).length > 0, text: (await problemsOf('Modern.java')).join('; ') }))
    check(level.ok, 'agent edits: syntax newer than the project\'s Java level is an error', level.text)
    rmSync(modern)

    // 5. A dependency is added to pom.xml together with code that uses it.
    const lang3 = path.join(os.homedir(), '.m2', 'repository', 'org', 'apache', 'commons', 'commons-lang3')
    const version = existsSync(lang3) ? readdirSync(lang3).filter((v) => existsSync(path.join(lang3, v, `commons-lang3-${v}.jar`))).pop() : null
    if (!version) console.log('     skipped: commons-lang3 is not in the local Maven repository')
    else {
      const pomFile = path.join(workspace, 'pom.xml')
      const pomBefore = readFileSync(pomFile, 'utf8')
      const uses = file('UsesLang.java')
      writeFileSync(uses, 'package demo;\n\nimport org.apache.commons.lang3.StringUtils;\n\npublic class UsesLang {\n    boolean blank(String s) {\n        return StringUtils.isBlank(s);\n    }\n}\n')
      const before = await until(async () => ({ ok: (await problemsOf('UsesLang.java')).length > 0 }))
      check(before.ok, 'agent edits: code using a library that is not a dependency is an error')
      writeFileSync(pomFile, pomBefore.replace('</dependencies>', `  <dependency>\n      <groupId>org.apache.commons</groupId>\n      <artifactId>commons-lang3</artifactId>\n      <version>${version}</version>\n    </dependency>\n  </dependencies>`))
      const resolved = await until(async () => ({ ok: (await problemsOf('UsesLang.java')).length === 0, text: (await problemsOf('UsesLang.java')).join('; ') }), 60_000)
      check(resolved.ok, `agent edits: adding the dependency to pom.xml on disk resolves it without a restart (${(resolved.ms / 1000).toFixed(1)}s)`, resolved.text)
      rmSync(uses)
      writeFileSync(pomFile, pomBefore)
      await until(async () => ({ ok: (await problemsOf('.java')).length === 0 }), 30_000)
    }
    const clean = await until(async () => ({ ok: tabErrors().length === 0 && (await problemsOf('.java')).length === 0 }), 30_000)
    check(clean.ok, 'agent edits: the project is clean again afterwards', (await problemsOf('.java')).join('; '))
  }

  // Problems on changed lines only: a warning already committed is left out, a new one is listed.
  {
    const { execFileSync } = await import('node:child_process')
    const warnFile = file('Warn.java')
    const before = 'package demo;\n\nimport java.util.List;\n\npublic class Warn {\n}\n'
    writeFileSync(warnFile, before)
    writeFileSync(path.join(workspace, '.editorconfig'), 'root = true\n[*]\nindent_style = space\n[*.java]\nindent_style = tab\ntab_width = 8\ntrim_trailing_whitespace = true\ninsert_final_newline = true\n')
    const gitIn = (...args) => execFileSync('git', args, { cwd: workspace, stdio: 'pipe' })
    gitIn('init', '-q')
    gitIn('config', 'user.email', 'test@example.com')
    gitIn('config', 'user.name', 'test')
    gitIn('config', 'core.autocrlf', 'false')
    // JDT LS rewrites target/ while git indexes it (a class file can vanish under git add on Windows).
    mkdirSync(path.join(workspace, '.git', 'info'), { recursive: true })
    writeFileSync(path.join(workspace, '.git', 'info', 'exclude'), 'target/\nbin/\n')
    gitIn('add', '-A')
    gitIn('commit', '-q', '-m', 'baseline')
    const warn = new Tab('warn', warnFile)
    await warn.open()
    // The project's .editorconfig comes back with the attach, for the editor's indentation.
    check(warn.attach?.indentation?.insertSpaces === false && warn.attach.indentation.tabSize === 8, ".editorconfig: the tab gets the project's indentation", JSON.stringify(warn.attach?.indentation))
    const tidied = await hooks.get('editor.save.before')?.({ workspaceId: `repo1::${workspace.split(path.sep).join('/')}`, path: path.relative(workspace, warnFile).split(path.sep).join('/'), languageId: 'java', text: 'class Warn {  \n\tint x;\t\n}' }, (e) => e.text)
    check(tidied === 'class Warn {\n\tint x;\n}\n', '.editorconfig: saving (a workspace-relative path, as Orca sends) trims trailing whitespace and adds the final newline', JSON.stringify(tidied))
    warn.text = before.replace('import java.util.List;\n', 'import java.util.List;\nimport java.util.Map;\n')
    writeFileSync(warnFile, warn.text)
    warn.notify('textDocument/didChange', { textDocument: { uri: warn.uri, version: ++warn.version }, contentChanges: [{ text: warn.text }] })
    await until(() => (warn.diagnostics ?? []).length >= 2, 30_000)
    const all = await warn.call('problems')
    const changed = await warn.call('problems', { changedOnly: true })
    const of = (r) => (r.files ?? []).filter((f) => /Warn\.java$/i.test(f.uri)).flatMap((f) => f.diagnostics.map((d) => d.message))
    check(of(all).length >= 2 && of(changed).length === 1 && /Map/.test(of(changed)[0]), 'Problems: "changed lines only" lists the new warning, not the committed one', JSON.stringify({ all: of(all), changed: of(changed) }))
    // Public API changes since HEAD: a new public method in the open tab (its text, not only the disk).
    writeFileSync(warnFile, warn.text.replace('public class Warn {\n', 'public class Warn {\n  private int hidden;\n'))
    warn.text = warn.text.replace('public class Warn {\n', 'public class Warn {\n  public String greet(String name) { return name; }\n  private int hidden;\n')
    warn.notify('textDocument/didChange', { textDocument: { uri: warn.uri, version: ++warn.version }, contentChanges: [{ text: warn.text }] })
    await sleep(300)
    const api = await warn.call('apiChanges')
    const apiFile = (api.files ?? []).find((f) => /Warn\.java$/.test(f.relative))
    check(api.git === true && apiFile?.changes.length === 1 && apiFile.changes[0].member === 'public String greet(String)' && /\+ Warn: public String greet\(String\)/.test(api.text ?? ''), 'API changes: a new public method since the last commit, from the tab\'s text; a private field is not API', JSON.stringify(api).slice(0, 300))
    await warn.close()
    rmSync(warnFile)
    rmSync(path.join(workspace, '.editorconfig'))
    rmSync(path.join(workspace, '.git'), { recursive: true, force: true })
    await sleep(1000)
  }

  // LightWeight: the syntax server alone answers, from its own workspace, without the debugger.
  settings.launchMode = 'LightWeight'
  settingsListener()
  const t5 = Date.now()
  while (!app4.detached && Date.now() - t5 < 20_000) await sleep(200)
  check(app4.detached, 'changing the mode to LightWeight restarts the server')
  const light = new Tab('app', file('App.java'))
  const lightReady = await light.open()
  check(true, `syntax server ready in ${(lightReady / 1000).toFixed(1)}s`)
  const lightSymbols = await light.request('textDocument/documentSymbol', { textDocument: { uri: light.uri } })
  check(JSON.stringify(lightSymbols.result ?? []).includes('main'), 'LightWeight: document symbols')
  const lightDef = await light.request('textDocument/definition', light.find('new Person()', 'Person()', 1))
  check(JSON.stringify(lightDef.result ?? []).includes('Person.java'), `LightWeight: go to definition inside the sources — ${JSON.stringify(lightDef.result ?? lightDef.error).slice(0, 160)}`)
  const lightInfo =String(await commands.get('runtimeInfo')())
  check(lightInfo.includes('輕量模式') && lightInfo.includes('未啟用'), 'LightWeight: runtime info says so, run/debug/test are off')
  const lightRun = await run(light, 'state')
  check(lightRun.state?.available === false, `LightWeight: run state says unavailable — ${JSON.stringify(lightRun).slice(0, 160)}`)
  settings.launchMode = 'Standard'
  settingsListener()
  const t6 = Date.now()
  while (!light.detached && Date.now() - t6 < 20_000) await sleep(200)
  check(light.detached, 'back to Standard restarts again')

  if (args.includes('--lombok-matrix')) {
    const repo = path.join(os.homedir(), '.m2', 'repository', 'org', 'projectlombok', 'lombok')
    const versions = existsSync(repo) ? readdirSync(repo).filter((v) => existsSync(path.join(repo, v, `lombok-${v}.jar`))) : []
    let tab = app4
    for (const version of versions) {
      settings.lombokJar = path.join(repo, version, `lombok-${version}.jar`)
      settingsListener()
      const t3 = Date.now()
      while (!tab.detached && Date.now() - t3 < 20_000) await sleep(200)
      tab = new Tab('app', file('App.java'))
      await tab.open()
      const t4 = Date.now()
      while (tab.diagnostics === null && Date.now() - t4 < 20_000) await sleep(200)
      const errs = (tab.diagnostics ?? []).filter((d) => (d.severity ?? 1) === 1)
      // Getters only exist if Lombok patched the compiler: ask for them on a Person.
      const body = tab.text.split(/\r?\n/)
      const line = body.findIndex((l) => l.includes('System.out'))
      tab.notify('textDocument/didChange', { textDocument: { uri: tab.uri, version: ++tab.version }, contentChanges: [{ text: [...body.slice(0, line), '        person.', ...body.slice(line)].join('\n') }] })
      const items = await tab.request('textDocument/completion', tab.at(line, 15))
      const getter = (items.result?.items ?? items.result ?? []).some((i) => String(i.label).startsWith('getName'))
      tab.notify('textDocument/didChange', { textDocument: { uri: tab.uri, version: ++tab.version }, contentChanges: [{ text: tab.text }] })
      const verdict = tab.diagnostics === null ? 'NO DIAGNOSTICS' : errs.length ? `BROKEN (${errs[0].message})` : getter ? 'works' : 'BROKEN (no getName in completion)'
      console.log(`     Lombok ${version}: ${verdict}`)
    }
  }
} catch (error) {
  check(false, 'run', error?.stack ?? String(error))
} finally {
  await deactivate()
  writeTrust(readTrust().filter((d) => !String(d.folder).startsWith(scratch) && !String(d.folder).startsWith(realpathSync.native(scratch))))
  // JDT LS gets `exit` after 1 s and is killed after 4 s; its files stay locked until then.
  await sleep(5000)
  // The JDT LS workspace of the scratch copy (see dataDir in src/worker/runtime.ts).
  const { createHash } = await import('node:crypto')
  const stateDir = process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA ?? '', 'orca-java') : process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Caches/orca-java') : path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'orca-java')
  const data = path.join(stateDir, 'data', `sample-maven-${createHash('sha256').update(workspace.toLowerCase()).digest('hex').slice(0, 16)}`)
  try {
    if (!args.includes('--keep')) rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
    else console.log(`kept ${data}`)
    if (!args.includes('--keep')) rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
    else console.log(`kept ${scratch}`)
  } catch (error) {
    console.log(`could not delete ${error.path ?? scratch}: ${error.message}`)
  }
}
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed`)
console.log(failures ? 'UPGRADE CHECK FAILED' : 'upgrade check ok')
process.exit(failures ? 1 : 0)
