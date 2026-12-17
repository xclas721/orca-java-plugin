// Offline checks of the agents' language-server command (src/worker/agentQuery.ts), with a fake
// language server; the real one is in the upgrade check. Run: npm test
import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { MCP_LAUNCHER } from '../src/worker/agentMcp'
import { answer, parseLocation, pickCharacter, QueryError, startAgentQueries, type QueryHost, type QueryHub } from '../src/worker/agentQuery'

let failures = 0
const eq = (actual: unknown, expected: unknown, what: string) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) {
    failures++
    console.log(`  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`)
  }
}
const fails = async (f: () => unknown, pattern: RegExp, what: string) => {
  try {
    await f()
    eq('no error', String(pattern), what)
  } catch (error) {
    eq(pattern.test(String((error as Error).message)), true, `${what} (${(error as Error).message.split('\n')[0]})`)
  }
}

// Real, as the command's own folder is (macOS: /var is /private/var).
const root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'orca-java-agent-')))
try {
  const cwd = root
  eq(parseLocation('src/A.java:12:greet', cwd), { file: path.join(root, 'src', 'A.java'), line: 12, column: null, name: 'greet' }, 'location with a name')
  eq(parseLocation('src/A.java:3:7', cwd).column, 7, 'location with a column')
  eq(parseLocation(path.join(root, 'A.java') + ':3', cwd).file, path.join(root, 'A.java'), 'an absolute path (a Windows drive colon is not the line)')
  await fails(() => parseLocation('A.java', cwd), /Expected/, 'no line: refused')

  eq(pickCharacter('    return greeter.greet(name);', null, 'greet'), 19, 'the named identifier, not a longer one containing it')
  eq(pickCharacter('  public String greet(Person p) {', null, null), 16, 'guess: the name before the first (')
  eq(pickCharacter('  private final int count = 0;', null, null), 20, 'guess: the name before =')
  eq(pickCharacter('abc', 2, null), 1, 'column is 1-based')
  await fails(() => pickCharacter('int x;', null, 'y'), /not on that line/, 'a name not on the line')
  await fails(() => pickCharacter('int x;', null, 'a.b('), /not a Java name/, 'not an identifier')

  const file = path.join(root, 'src', 'demo', 'Greeter.java')
  mkdirSync(path.dirname(file), { recursive: true })
  const source = 'package demo;\n\npublic class Greeter {\n  public String greet(String name) {\n    return "Hi " + name;\n  }\n}\n'
  writeFileSync(file, source)
  const uri = pathToFileURL(file).href
  const asked: { method: string; params: any }[] = []
  const hub: QueryHub = {
    root,
    currentText: async (f) => (f === file ? source : null),
    problems: () => ({ files: [{ uri, diagnostics: [{ range: { start: { line: 4, character: 4 }, end: { line: 4, character: 10 } }, severity: 1, message: 'Type mismatch', code: '16777233' }] }], truncated: false }),
    query: async (method, params) => {
      asked.push({ method, params })
      if (method === 'textDocument/references') return [{ uri, range: { start: { line: 3, character: 16 }, end: { line: 3, character: 21 } } }, { uri: 'jdt://contents/rt.jar/java.util/List.class?x', range: { start: { line: 0, character: 0 } } }]
      if (method === 'textDocument/documentSymbol') return [{ name: 'Greeter', kind: 5, selectionRange: { start: { line: 2 } }, children: [{ name: 'greet(String)', detail: ': String', kind: 6, selectionRange: { start: { line: 3 } } }] }]
      if (method === 'textDocument/prepareCallHierarchy') return [{ name: 'greet(String)', detail: 'demo.Greeter', uri, range: {}, selectionRange: {} }]
      if (method === 'callHierarchy/incomingCalls') return [{ from: { name: 'main(String[])', detail: 'demo.App', uri, selectionRange: { start: { line: 4, character: 4 } } }, fromRanges: [{ start: { line: 4, character: 11 } }] }]
      if (method === 'textDocument/hover') return { contents: [{ language: 'java', value: 'String demo.Greeter.greet(String name)' }, 'Says hello.'] }
      if (method === 'textDocument/prepareTypeHierarchy') return [{ name: 'Greeter', detail: 'demo', kind: 5, uri, selectionRange: { start: { line: 2, character: 13 } } }]
      if (method === 'typeHierarchy/subtypes') return [{ name: 'LoudGreeter', detail: 'demo', kind: 5, uri, selectionRange: { start: { line: 2, character: 13 } } }]
      if (method === 'typeHierarchy/supertypes') return [{ name: 'Object', detail: 'java.lang', kind: 5, uri: 'jdt://contents/java.base/java.lang/Object.java?=sample-maven/C:%5C/jdk-17%5C/lib%5C/jrt-fs.jar%60java.base=/maven.pomderived=/true=/%3Cjava.lang(Object.class', selectionRange: { start: { line: 0, character: 0 } } }]
      return null
    },
  }
  const host: QueryHost = { hubFor: (p) => (p.startsWith(root) ? hub : null), apiChanges: async () => 'No changes to the public API since the last commit.', roots: () => [root] }

  eq(await answer(host, cwd, ['references', 'src/demo/Greeter.java:4:greet']), '2 reference(s) of greet:\nsrc/demo/Greeter.java:4:17  public String greet(String name) {\njava.util.List (library)', 'references: relative paths, the line, library classes by name')
  eq(asked.at(-1)!.params.position, { line: 3, character: 16 }, 'references: asked at the named identifier')
  eq(asked.at(-1)!.params.context, { includeDeclaration: false }, 'references: without the declaration')
  eq(await answer(host, path.join(root, 'src'), ['outline', 'demo/Greeter.java']), 'Outline of demo/Greeter.java:\n3: class Greeter\n  4: method greet(String) : String', 'outline, relative to the caller folder')
  eq(await answer(host, cwd, ['callers', 'src/demo/Greeter.java:4']), '1 caller(s) of greet(String) (demo.Greeter):\nsrc/demo/Greeter.java:5:12  return "Hi " + name;    in main(String[]) (demo.App)', 'callers')
  eq(await answer(host, cwd, ['hover', 'src/demo/Greeter.java:4:greet']), 'String demo.Greeter.greet(String name)\n\nSays hello.', 'hover')
  eq(await answer(host, cwd, ['subtypes', 'src/demo/Greeter.java:3:Greeter']), '1 direct subtype(s) of Greeter (demo):\nclass demo.LoudGreeter  src/demo/Greeter.java:3:14  public class Greeter {', 'subtypes')
  eq(asked.at(-1)!.method, 'typeHierarchy/subtypes', 'subtypes: asked with the prepared item')
  eq(await answer(host, cwd, ['supertypes', 'src/demo/Greeter.java:3:Greeter']), '1 direct supertype(s) of Greeter (demo):\nclass java.lang.Object  java.lang.Object (library)', 'supertypes: a JDK class with sources attached, by name')
  eq(await answer(host, cwd, ['problems', 'src']), 'Java problems in src (1 error, 0 warnings):\nsrc/demo/Greeter.java:5:5: error: Type mismatch [16777233]\n    return "Hi " + name;', 'problems in a folder')
  eq(await answer(host, cwd, ['problems', 'other']), 'No Java problems in other.', 'problems elsewhere: none')
  eq((await answer(host, cwd, ['problems', '--errors', 'src'])).split('\n')[0], 'Java problems in src (1 error, 0 warnings):', 'problems --errors: errors only')
  eq((await answer(host, cwd, [])).startsWith('orca-java: ask'), true, 'no command: the usage')
  await fails(() => answer(host, os.tmpdir(), ['outline', 'X.java']), /No Java project found .*not inside a workspace open in Orca/, 'a file outside every workspace: says so')
  // A lightweight server (project not trusted): no index, so it says why instead of an LSP error.
  {
    const light: QueryHub = { ...hub, refuses: (c) => (['references', 'callers', 'symbols'].includes(c) ? `"${c}" needs the project's build imported` : null), limits: () => 'Note: lightweight' }
    const lightHost: QueryHost = { ...host, hubFor: (p) => (p.startsWith(root) ? light : null), hubsFor: () => [light] }
    const before = asked.length
    await fails(() => answer(lightHost, cwd, ['references', 'src/demo/Greeter.java:4:greet']), /"references" needs the project's build imported/, 'lightweight: references refused with the reason')
    await fails(() => answer(lightHost, cwd, ['symbols', 'Greeter']), /"symbols" needs the project's build imported/, 'lightweight: symbols refused with the reason')
    eq(asked.length, before, 'lightweight: the refused questions never reach the server')
    eq((await answer(lightHost, cwd, ['outline', 'src/demo/Greeter.java'])).endsWith('Note: lightweight'), true, 'lightweight: outline still answered, with the note')
  }
  // A host that starts the project's server for the question (no tab open), and one still starting.
  {
    let started = 0
    const lazy: QueryHost = {
      hubFor: async (p) => (p.startsWith(root) ? (started++, hub) : null),
      apiChanges: async () => '',
      roots: async () => [root],
    }
    eq((await answer(lazy, cwd, ['outline', 'src/demo/Greeter.java'])).split('\n')[0], 'Outline of src/demo/Greeter.java:', 'a server started for the question answers it')
    eq(started, 1, 'the host was asked for the project once')
    const starting: QueryHost = {
      hubFor: async () => {
        throw new QueryError('The Java language server for /p is still starting (Importing 40%). Ask again in a minute.')
      },
      apiChanges: async () => '',
    }
    await fails(() => answer(starting, cwd, ['outline', 'src/demo/Greeter.java']), /still starting \(Importing 40%\)\. Ask again/, 'a server still starting: says so and when to ask again')
  }
  await fails(() => answer(host, cwd, ['frobnicate']), /Unknown command/, 'unknown command')
  await fails(() => answer(host, cwd, ['references', 'src/demo/Greeter.java:99']), /has no line 99/, 'a line past the end')

  // The command itself, through the local server.
  const dir = path.join(root, 'agent')
  const stop = await startAgentQueries(dir, host, () => {})
  try {
    const run = (args: string[]) =>
      new Promise<{ code: number; out: string; err: string }>((resolve) => {
        execFile(process.execPath, [path.join(dir, 'orca-java.mjs'), ...args], { cwd }, (error, out, err) => resolve({ code: error ? Number((error as any).code ?? 1) : 0, out: String(out), err: String(err) }))
      })
    const ok = await run(['outline', 'src/demo/Greeter.java'])
    eq([ok.code, ok.out.split('\n')[0]], [0, 'Outline of src/demo/Greeter.java:'], 'the command: answered through the server')
    const bad = await run(['outline'])
    eq([bad.code, /Usage/.test(bad.err)], [1, true], 'the command: a mistake goes to stderr with exit code 1')
    const endpoint = JSON.parse(readFileSync(path.join(dir, 'endpoint.json'), 'utf8'))
    const status = async (init: RequestInit) => (await fetch(`http://127.0.0.1:${endpoint.port}/query`, init)).status
    eq(await status({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: 'wrong', cwd, args: [] }) }), 403, 'a wrong token: refused')
    eq(await status({ method: 'GET' }), 404, 'anything but the command: not found')
    eq(existsSync(path.join(dir, 'orca-java.cmd')) && existsSync(path.join(dir, 'orca-java')), true, 'wrappers for cmd and sh')

    // The MCP server, started the way the manifest's mcpServers entry starts it, from another folder.
    const manifest = JSON.parse(readFileSync('orca-plugin.json', 'utf8'))
    const entry = manifest.contributes.mcpServers?.[0]
    eq([entry?.name, entry?.command, entry?.args?.[0], entry?.args?.[1] === MCP_LAUNCHER], ['java', 'node', '-e', true], 'manifest: the MCP launcher is the one in src/worker/agentMcp.ts')
    const mcp = spawn(process.execPath, ['-e', MCP_LAUNCHER], { cwd: os.tmpdir(), env: { ...process.env, ORCA_JAVA_AGENT_DIR: dir }, stdio: ['pipe', 'pipe', 'pipe'] })
    const replies = new Map<number, any>()
    let buffer = ''
    mcp.stdout.setEncoding('utf8')
    mcp.stdout.on('data', (chunk: string) => {
      buffer += chunk
      for (let nl = buffer.indexOf('\n'); nl >= 0; nl = buffer.indexOf('\n')) {
        const message = JSON.parse(buffer.slice(0, nl))
        buffer = buffer.slice(nl + 1)
        replies.set(message.id, message)
      }
    })
    let nextId = 1
    const rpc = async (method: string, params?: unknown) => {
      const id = nextId++
      mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
      for (const started = Date.now(); !replies.has(id) && Date.now() - started < 10_000; ) await new Promise((r) => setTimeout(r, 20))
      return replies.get(id)
    }
    try {
      const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } })
      eq([init?.result?.protocolVersion, !!init?.result?.capabilities?.tools], ['2025-06-18', true], 'MCP: initialize')
      mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
      const tools = (await rpc('tools/list'))?.result?.tools ?? []
      eq(tools.map((t: any) => t.name).includes('java_references') && tools.every((t: any) => t.inputSchema?.type === 'object'), true, `MCP: tools listed (${tools.length})`)
      // A path relative to the project, from a server whose folder is elsewhere.
      const outline = (await rpc('tools/call', { name: 'java_outline', arguments: { file: 'src/demo/Greeter.java' } }))?.result
      eq([outline?.isError, String(outline?.content?.[0]?.text).split('\n')[1]], [false, '3: class Greeter'], 'MCP: a tool call answered, the path found under the project')
      const missing = (await rpc('tools/call', { name: 'java_outline', arguments: {} }))?.result
      eq(missing?.isError, true, 'MCP: a missing argument is an error result')
    } finally {
      mcp.kill()
    }
  } finally {
    stop()
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}

console.log(failures ? `${failures} failure(s)` : 'agent query ok')
process.exit(failures ? 1 : 0)
