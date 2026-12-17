// Language-server answers for agents. An agent in an Orca terminal has only the files and the build
// output; the language server knows where a method is defined, who calls it, what a name resolves to
// and what does not compile. This worker serves those questions on 127.0.0.1 (a random port and a
// token, written to a file only this user can read), read-only, and leaves a small command next to
// it: `node <state>/agent/orca-java.mjs references src/main/java/demo/Greeter.java:12:greet`.
// The answers are plain text in `path:line:column` form, paths relative to the caller's folder.

import { randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { problemsText, type AgentProblemFile, type AgentSeverity } from '../agentText'
import { MCP_SCRIPT } from './agentMcp'

/** What a query needs of a project's language server (a Hub). */
export type QueryHub = {
  root: string
  query: (method: string, params: unknown, timeoutMs?: number) => Promise<any>
  problems: () => { files: { uri: string; diagnostics: any[] }[]; truncated: boolean }
  currentText: (file: string) => Promise<string | null>
  /** Catch up with files just changed on disk; `build`: and with the problems they cause. */
  settle?: (build: boolean) => Promise<void>
  /** What limits this server's answers (lightweight mode), for the end of an answer. */
  limits?: () => string | null
  /** Why this server cannot answer `command` at all (lightweight mode has no index), or null. */
  refuses?: (command: string) => string | null
}

/** What a lightweight (syntax-only) server cannot answer: these need the build imported. */
export const NEEDS_IMPORT = ['references', 'callers', 'implementations', 'subtypes', 'supertypes', 'symbols', 'problems']

type Maybe<T> = T | Promise<T>

export type QueryHost = {
  /**
   * The language server of the project `file` (or folder) is in: the running one, or one started for
   * the question. Null when the path is in no project Orca has open. May throw a QueryError (still starting).
   */
  hubFor: (fileOrDir: string) => Maybe<QueryHub | null>
  apiChanges: (hub: QueryHub) => Promise<string>
  /** From a folder: every running project server it is in or holds (several below a repository root). */
  hubsFor?: (dir: string) => Maybe<QueryHub[]>
  /** Folders a relative path may be relative to when not to the caller's (an MCP server's folder may be anything). */
  roots?: () => Maybe<string[]>
}

export const USAGE = `orca-java: ask the Java language server running in Orca.

  orca-java definition <file>:<line>[:<column>|:<name>]     where a name is declared
  orca-java references <file>:<line>[:<column>|:<name>]     every use of it
  orca-java callers <file>:<line>[:<column>|:<name>]        the methods that call it
  orca-java implementations <file>:<line>[:<column>|:<name>]
  orca-java subtypes <file>:<line>[:<column>|:<name>]       the classes that extend or implement a type
  orca-java supertypes <file>:<line>[:<column>|:<name>]     what a type extends and implements
  orca-java hover <file>:<line>[:<column>|:<name>]          its type, signature and Javadoc
  orca-java outline <file>                                  the types and members of a file
  orca-java symbols <query>                                 find types and members by name
  orca-java problems [--errors] [<file or folder>]          compile errors (and warnings) now
  orca-java api-changes                                     public API changes since the last commit

Lines and columns are 1-based. <name> picks the column of that name on the line, e.g.
src/main/java/demo/Greeter.java:12:greet. Paths are relative to the current folder.
The first question about a project starts its language server in Orca (that can take a minute);
it stops after 10 minutes without questions. Unsaved changes in Orca's Java editor tabs are included.`

const SYMBOL_KINDS = ['', 'file', 'module', 'namespace', 'package', 'class', 'method', 'property', 'field', 'constructor', 'enum', 'interface', 'function', 'variable', 'constant', 'string', 'number', 'boolean', 'array', 'object', 'key', 'null', 'enum constant', 'struct', 'event', 'operator', 'type parameter']
const SEVERITY: Record<number, AgentSeverity> = { 1: 'error', 2: 'warning', 3: 'info', 4: 'hint' }
const KEYWORDS = new Set(['public', 'protected', 'private', 'static', 'final', 'abstract', 'synchronized', 'native', 'default', 'void', 'return', 'new', 'class', 'interface', 'enum', 'record', 'extends', 'implements', 'throws', 'this', 'super', 'if', 'for', 'while', 'var', 'int', 'long', 'boolean', 'double', 'float', 'char', 'byte', 'short'])

export class QueryError extends Error {}

/** `file:line[:column|:name]`, the file resolved against `cwd`. */
export function parseLocation(arg: string, cwd: string): { file: string; line: number; column: number | null; name: string | null } {
  const m = /^(.+?\.java):(\d+)(?::(.+))?$/i.exec(arg.trim())
  if (!m) throw new QueryError(`Expected <file>.java:<line>[:<column>|:<name>], got "${arg}"`)
  const rest = m[3] ?? null
  const column = rest && /^\d+$/.test(rest) ? Number(rest) : null
  // Git Bash's /c/Users/… on Windows.
  const file = process.platform === 'win32' ? m[1].replace(/^\/([a-zA-Z])\//, '$1:/') : m[1]
  return { file: path.resolve(cwd, file), line: Number(m[2]), column, name: rest && column === null ? rest : null }
}

/**
 * The 0-based character on `text` (one line) to ask about: the column given, the named identifier,
 * or a guess: the name before the first '(' (a method), else the last name before '=', ';' or '{'.
 */
export function pickCharacter(text: string, column: number | null, name: string | null): number {
  if (column !== null) return Math.max(0, column - 1)
  if (name) {
    if (!/^[A-Za-z_$][\w$]*$/.test(name)) throw new QueryError(`"${name}" is not a Java name; use :<column> instead`)
    const at = new RegExp(`(?<![\\w$])${name.replace(/[$.]/g, '\\$&')}(?![\\w$])`).exec(text)
    if (!at) throw new QueryError(`"${name}" is not on that line: ${text.trim()}`)
    return at.index
  }
  const ids = [...text.matchAll(/[A-Za-z_$][\w$]*/g)].filter((m) => !KEYWORDS.has(m[0]))
  const paren = text.indexOf('(')
  const beforeParen = ids.filter((m) => paren >= 0 && m.index! < paren).pop()
  if (beforeParen) return beforeParen.index!
  const stop = text.search(/[=;{]/)
  const beforeStop = ids.filter((m) => stop < 0 || m.index! < stop).pop()
  if (beforeStop) return beforeStop.index!
  throw new QueryError(`Nothing to ask about on that line; add :<name> or :<column>`)
}

/** A library class URI (jdt://contents/…/java.util/List.class?…) as `java.util.List (library)`. */
function libraryName(uri: string): string | null {
  // …/java.util/List.class?… from a jar; …/java.lang/Object.java?… with the JDK's sources attached.
  const m = /^jdt:\/\/contents\/[^/]+\/([^/]+)\/([^?/]+?)\.(?:class|java)\?/.exec(decodeURIComponent(uri))
  return m ? `${m[1]}.${m[2]} (library)` : null
}

class Printer {
  private texts = new Map<string, string[] | null>()
  constructor(
    private hub: QueryHub,
    private cwd: string,
  ) {}

  path(file: string): string {
    const relative = path.relative(this.cwd, file)
    return relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? relative.split(path.sep).join('/') : file
  }

  async lineOf(file: string, line: number): Promise<string | undefined> {
    if (!this.texts.has(file)) this.texts.set(file, (await this.hub.currentText(file))?.split(/\r?\n/) ?? null)
    return this.texts.get(file)?.[line]
  }

  /** `path:line:column  code`, or the library class. */
  async location(uri: string, range: { start: { line: number; character: number } } | undefined): Promise<string> {
    if (!uri.startsWith('file:')) return libraryName(uri) ?? uri
    const file = fileURLToPath(uri)
    const start = range?.start ?? { line: 0, character: 0 }
    const code = (await this.lineOf(file, start.line))?.trim()
    return `${this.path(file)}:${start.line + 1}:${start.character + 1}${code ? `  ${code}` : ''}`
  }
}

const asList = (result: unknown): any[] => (Array.isArray(result) ? result : result ? [result] : [])
const locationOf = (l: any) => ({ uri: l.targetUri ?? l.uri, range: l.targetSelectionRange ?? l.range })

/** Answers one command line, as text, with what limits it (a project not trusted) at the end. */
export async function answer(host: QueryHost, cwd: string, args: string[]): Promise<string> {
  const used = new Set<QueryHub>()
  const text = await answerWith(host, cwd, args, used)
  const notices = [...new Set([...used].map((hub) => hub.limits?.()).filter((n): n is string => !!n))]
  return notices.length ? `${text}\n\n${notices.join('\n')}` : text
}

/** The real path of `p` when it exists: the language servers' roots are real paths. */
function real(p: string): string {
  try {
    return realpathSync.native(p)
  } catch {
    return p
  }
}

async function answerWith(host: QueryHost, callerCwd: string, args: string[], used: Set<QueryHub>): Promise<string> {
  const [command, ...rest] = args
  if (!command || command === 'help' || command === '--help' || command === '-h') return USAGE
  // A terminal may sit in a folder reached through a link (a symlink, macOS /var, a Windows short name).
  const cwd = real(callerCwd)
  const roots = (await host.roots?.()) ?? []
  // Relative to the caller's folder; failing that, to a project or workspace folder that has it.
  const resolve = (relative: string) => {
    const here = path.resolve(cwd, relative)
    if (existsSync(here) || path.isAbsolute(relative)) return real(here)
    return real(roots.map((root) => path.resolve(root, relative)).find((p) => existsSync(p)) ?? here)
  }
  const hubOf = async (fileOrDir: string) => {
    const hub = await host.hubFor(fileOrDir)
    if (!hub) throw new QueryError(`No Java project found for ${fileOrDir}: it is not inside a workspace open in Orca.`)
    const refused = hub.refuses?.(command)
    if (refused) throw new QueryError(refused)
    used.add(hub)
    return hub
  }
  /** From a folder: its project, or all the projects below it (those that can answer the command). */
  const hubsOf = async (dir: string): Promise<QueryHub[]> => {
    const all = (await host.hubsFor?.(dir)) ?? []
    const list = all.filter((hub) => !hub.refuses?.(command))
    if (all.length && !list.length) throw new QueryError(all[0].refuses!(command)!)
    list.forEach((hub) => used.add(hub))
    return list.length ? list : [await hubOf(dir)]
  }
  const settled = async (hub: QueryHub, build = false) => {
    await hub.settle?.(build)
    return hub
  }

  if (['definition', 'references', 'callers', 'implementations', 'hover', 'subtypes', 'supertypes'].includes(command)) {
    if (!rest[0]) throw new QueryError(`Usage: orca-java ${command} <file>:<line>[:<column>|:<name>]`)
    const parsed = parseLocation(rest[0], cwd)
    const where = { ...parsed, file: resolve(path.relative(cwd, parsed.file)) }
    const hub = await settled(await hubOf(where.file))
    const out = new Printer(hub, cwd)
    const text = await out.lineOf(where.file, where.line - 1)
    if (text === undefined) throw new QueryError(`${out.path(where.file)} has no line ${where.line}`)
    const position = { line: where.line - 1, character: pickCharacter(text, where.column, where.name) }
    const textDocument = { uri: pathToFileURL(where.file).href }
    const target = `${out.path(where.file)}:${position.line + 1}:${position.character + 1}`
    if (command === 'hover') {
      const result = await hub.query('textDocument/hover', { textDocument, position })
      const contents = asList(result?.contents)
        .map((c) => (typeof c === 'string' ? c : c.value ?? ''))
        .join('\n\n')
        .trim()
      return contents || `Nothing known about ${target}`
    }
    if (command === 'subtypes' || command === 'supertypes') {
      const items = asList(await hub.query('textDocument/prepareTypeHierarchy', { textDocument, position }))
      if (!items.length) return `No type at ${target}`
      const lines: string[] = []
      for (const item of items) {
        const found = asList(await hub.query(`typeHierarchy/${command}`, { item }, 60_000))
        lines.push(`${found.length ? found.length : 'No'} ${command === 'subtypes' ? 'direct subtype(s)' : 'direct supertype(s)'} of ${item.name}${item.detail ? ` (${item.detail})` : ''}:`)
        for (const t of found) lines.push(`${SYMBOL_KINDS[t.kind] ?? 'type'} ${t.detail ? `${t.detail}.` : ''}${t.name}  ${await out.location(t.uri, t.selectionRange)}`)
      }
      return lines.join('\n')
    }
    if (command === 'callers') {
      const items = asList(await hub.query('textDocument/prepareCallHierarchy', { textDocument, position }))
      if (!items.length) return `No method at ${target}`
      const lines: string[] = []
      for (const item of items) {
        const calls = asList(await hub.query('callHierarchy/incomingCalls', { item }, 60_000))
        lines.push(`${calls.length ? calls.length : 'No'} caller(s) of ${item.name}${item.detail ? ` (${item.detail})` : ''}:`)
        for (const call of calls) {
          for (const range of call.fromRanges?.length ? call.fromRanges : [call.from.selectionRange]) lines.push(`${await out.location(call.from.uri, range)}    in ${call.from.name}${call.from.detail ? ` (${call.from.detail})` : ''}`)
        }
      }
      return lines.join('\n')
    }
    const method = command === 'definition' ? 'textDocument/definition' : command === 'references' ? 'textDocument/references' : 'textDocument/implementation'
    const params = command === 'references' ? { textDocument, position, context: { includeDeclaration: false } } : { textDocument, position }
    const found = asList(await hub.query(method, params, 60_000)).map(locationOf)
    const word = /^[\w$]+/.exec(text.slice(position.character))?.[0] ?? target
    if (!found.length) return `No ${command} found for ${word} at ${target}`
    const lines = [`${found.length} ${command === 'definition' ? 'definition(s)' : command === 'references' ? 'reference(s)' : 'implementation(s)'} of ${word}:`]
    for (const l of found.slice(0, 300)) lines.push(await out.location(l.uri, l.range))
    if (found.length > 300) lines.push(`… and ${found.length - 300} more`)
    return lines.join('\n')
  }

  if (command === 'outline') {
    if (!rest[0]) throw new QueryError('Usage: orca-java outline <file>')
    const file = resolve(rest[0])
    const hub = await settled(await hubOf(file))
    const out = new Printer(hub, cwd)
    const symbols = asList(await hub.query('textDocument/documentSymbol', { textDocument: { uri: pathToFileURL(file).href } }))
    const lines = [`Outline of ${out.path(file)}:`]
    const walk = (list: any[], depth: number) => {
      for (const s of list) {
        const line = (s.selectionRange ?? s.location?.range)?.start?.line ?? 0
        lines.push(`${'  '.repeat(depth)}${line + 1}: ${SYMBOL_KINDS[s.kind] ?? 'symbol'} ${s.name}${s.detail ? ` ${s.detail}` : ''}`)
        if (Array.isArray(s.children)) walk(s.children, depth + 1)
      }
    }
    walk(symbols, 0)
    return lines.length > 1 ? lines.join('\n') : `${out.path(file)} has no types`
  }

  if (command === 'symbols') {
    const query = rest.join(' ').trim()
    if (!query) throw new QueryError('Usage: orca-java symbols <query>')
    const hubs = await hubsOf(cwd)
    const out = new Printer(hubs[0], cwd)
    const found: any[] = []
    const seen = new Set<string>()
    for (const hub of hubs) {
      await settled(hub)
      for (const s of asList(await hub.query('workspace/symbol', { query }, 60_000))) {
        // Several projects see the same libraries.
        const key = `${s.location?.uri}#${s.location?.range?.start?.line}#${s.name}`
        if (!seen.has(key)) found.push(s)
        seen.add(key)
      }
    }
    // The project's own first, libraries after.
    found.sort((a, b) => Number(!String(a.location?.uri).startsWith('file:')) - Number(!String(b.location?.uri).startsWith('file:')))
    if (!found.length) return `No symbols match "${query}"`
    const lines = [`Symbols matching "${query}":`]
    for (const s of found.slice(0, 50)) lines.push(`${SYMBOL_KINDS[s.kind] ?? 'symbol'} ${s.containerName ? `${s.containerName}.` : ''}${s.name}  ${await out.location(s.location.uri, s.location.range)}`)
    if (found.length > 50) lines.push(`… and ${found.length - 50} more; narrow the query`)
    return lines.join('\n')
  }

  if (command === 'problems') {
    const errorsOnly = rest.includes('--errors')
    const target = rest.find((a) => a !== '--errors')
    const scope = target ? resolve(target) : cwd
    const hubs = await hubsOf(scope)
    const out = new Printer(hubs[0], cwd)
    let truncated = false
    const files: { uri: string; diagnostics: any[] }[] = []
    for (const hub of hubs) {
      await settled(hub, true)
      const some = hub.problems()
      files.push(...some.files)
      truncated ||= some.truncated
    }
    const within = (file: string) => {
      const relative = path.relative(scope, file)
      return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
    }
    const list: AgentProblemFile[] = []
    for (const f of files) {
      let file: string
      try {
        file = fileURLToPath(f.uri)
      } catch {
        continue
      }
      // A deleted file's last diagnostics may never be cleared.
      if (!within(file) || !existsSync(file)) continue
      const problems = []
      for (const d of f.diagnostics) {
        problems.push({
          line: d.range.start.line + 1,
          column: d.range.start.character + 1,
          severity: SEVERITY[d.severity ?? 1] ?? 'info',
          message: String(d.message),
          code: d.code === undefined || d.code === null ? undefined : String(d.code),
          text: await out.lineOf(file, d.range.start.line),
        })
      }
      list.push({ path: out.path(file), problems })
    }
    const text = problemsText(list, { scope: target ? out.path(scope) : 'this folder', includeWarnings: !errorsOnly })
    return truncated ? `${text}\n(the language server listed only the first problems)` : text
  }

  if (command === 'api-changes') return (await Promise.all((await hubsOf(cwd)).map((hub) => host.apiChanges(hub)))).join('\n\n')

  throw new QueryError(`Unknown command "${command}".\n\n${USAGE}`)
}

/** The command an agent runs: it finds the port and token next to itself and asks. */
export const CLI_SCRIPT = `#!/usr/bin/env node
// orca-java: ask the Java language server running in Orca (written by the Orca Java plugin).
import { readFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(fileURLToPath(import.meta.url))
let endpoint
try {
  endpoint = JSON.parse(readFileSync(path.join(dir, 'endpoint.json'), 'utf8'))
} catch {
  console.error('orca-java: the Orca Java plugin is not running (open Orca and check that Brewhale is enabled).')
  process.exit(2)
}
const body = JSON.stringify({ token: endpoint.token, cwd: process.cwd(), args: process.argv.slice(2) })
const request = http.request(
  { host: '127.0.0.1', port: endpoint.port, method: 'POST', path: '/query', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } },
  (response) => {
    let out = ''
    response.setEncoding('utf8')
    response.on('data', (chunk) => (out += chunk))
    response.on('end', () => {
      ;(response.statusCode === 200 ? process.stdout : process.stderr).write(out.endsWith('\\n') ? out : out + '\\n')
      process.exit(response.statusCode === 200 ? 0 : 1)
    })
  },
)
request.setTimeout(150000, () => request.destroy(new Error('timed out')))
request.on('error', (error) => {
  console.error('orca-java: cannot reach the Orca Java plugin (' + error.message + '). Is Orca open?')
  process.exit(2)
})
request.end(body)
`

/** Where the command and its endpoint live (ORCA_JAVA_AGENT_DIR: elsewhere, for tests). */
export const agentDir = (state: string) => process.env.ORCA_JAVA_AGENT_DIR || path.join(state, 'agent')

/**
 * Serves queries on 127.0.0.1 and writes the command, its Windows / POSIX wrappers and the endpoint
 * (port and token) into `dir`. Returns a function that stops serving.
 */
export async function startAgentQueries(dir: string, host: QueryHost, log: (line: string) => void): Promise<() => void> {
  const token = randomBytes(24).toString('hex')
  const expected = Buffer.from(token)
  const server = http.createServer((req, res) => {
    const reply = (status: number, text: string) => {
      res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(text)
    }
    // Only the command: no browser page (a different Host, or no JSON body) gets anything.
    const port = (server.address() as { port: number } | null)?.port
    if (req.method !== 'POST' || req.url !== '/query' || req.headers.host !== `127.0.0.1:${port}` || !String(req.headers['content-type']).startsWith('application/json')) return reply(404, 'not found')
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      body += chunk
      if (body.length > 65_536) req.destroy()
    })
    req.on('end', async () => {
      let input: { token?: unknown; cwd?: unknown; args?: unknown }
      try {
        input = JSON.parse(body)
      } catch {
        return reply(400, 'bad request')
      }
      const given = Buffer.from(String(input.token ?? ''))
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return reply(403, 'forbidden')
      const args = Array.isArray(input.args) ? input.args.map(String) : []
      const cwd = typeof input.cwd === 'string' && path.isAbsolute(input.cwd) ? input.cwd : process.cwd()
      try {
        reply(200, await answer(host, cwd, args))
      } catch (error) {
        if (!(error instanceof QueryError)) log(`[agent] ${args.join(' ')}: ${(error as Error)?.message ?? error}`)
        reply(400, `orca-java: ${(error as Error)?.message ?? error}`)
      }
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const port = (server.address() as { port: number }).port
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'orca-java.mjs'), CLI_SCRIPT)
  writeFileSync(path.join(dir, 'mcp.mjs'), MCP_SCRIPT)
  writeFileSync(path.join(dir, 'orca-java.cmd'), '@node "%~dp0orca-java.mjs" %*\r\n')
  writeFileSync(path.join(dir, 'orca-java'), '#!/bin/sh\nexec node "$(dirname "$0")/orca-java.mjs" "$@"\n', { mode: 0o755 })
  writeFileSync(path.join(dir, 'endpoint.json'), JSON.stringify({ port, token, pid: process.pid }), { mode: 0o600 })
  log(`[agent] queries on 127.0.0.1:${port} (${path.join(dir, 'orca-java.mjs')})`)
  return () => server.close()
}
