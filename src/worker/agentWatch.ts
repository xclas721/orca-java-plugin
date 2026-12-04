// Agents and the language server. When an agent in an Orca terminal edits Java files and leaves
// new compile errors, its next tool call is stopped once with those errors as the reason, so the
// agent sees them without running a build. Claude Code waits for `agent.tool.before` and shows
// the agent a denial's reason; `agent.tool.after` tells us an edit happened.
//
// Only errors that were not there before the edit count, in any file of the project (a changed
// signature breaks its callers). The check needs the project's language server: when an agent edits
// a Java file of a project with none running, one is started for it in the background, and the
// agent's edits are checked from the next one on (the first has nothing to compare with).
//
// Known issue: on Windows (Orca 1.4.286 and 1.4.287) Orca's hook binary answers Claude Code with
// `{}` without waiting for plugins, so the denial never reaches the agent:
// https://github.com/stablyai/orca/issues/49004. Nothing here works around it.

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { problemsText, type AgentProblemFile } from '../agentText'
import { inside } from './files'
import type { Hub } from './hub'

/** Claude Code's file tools, which name the file in `file_path`. */
const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit'])
/** Orca gives a `before` hook 2 s; leave room for the rest. */
const WAIT_IN_HOOK_MS = 1500
const QUIET_MS = 700
const SETTLE_LIMIT_MS = 15_000

export type ToolEvent = { agent: string; workspaceId: string | null; terminalId?: string; tool: string; input: unknown; output?: unknown }

/** The Java files a tool call writes. */
export function editedJavaFiles(tool: string, input: unknown): string[] {
  if (!EDIT_TOOLS.has(tool)) return []
  const file = (input as { file_path?: unknown } | null)?.file_path
  return typeof file === 'string' && /\.java$/i.test(file) ? [file] : []
}

export type ErrorEntry = { uri: string; line: number; character: number; message: string; code?: string }

/** The project's errors, keyed so that the same error after lines moved is the same key. */
export function errorsOf(files: { uri: string; diagnostics: any[] }[]): Map<string, ErrorEntry> {
  const out = new Map<string, ErrorEntry>()
  for (const file of files) {
    for (const d of file.diagnostics) {
      if ((d.severity ?? 1) !== 1) continue
      const code = d.code === undefined || d.code === null ? undefined : String(d.code)
      const base = `${file.uri.toLowerCase()}|${code ?? ''}|${d.message}`
      let key = base
      for (let n = 2; out.has(key); n++) key = `${base}#${n}`
      out.set(key, { uri: file.uri, line: d.range.start.line, character: d.range.start.character, message: String(d.message), code })
    }
  }
  return out
}

/** Errors in `after` that `before` did not have. */
export function introduced(before: Map<string, ErrorEntry>, after: Map<string, ErrorEntry>): ErrorEntry[] {
  return [...after].filter(([key]) => !before.has(key)).map(([, entry]) => entry)
}

export function reportText(errors: ErrorEntry[], relative: (file: string) => string, source: (file: string) => string | undefined): string {
  const byFile = new Map<string, AgentProblemFile>()
  for (const e of errors) {
    const file = fileURLToPath(e.uri)
    const entry = byFile.get(file) ?? { path: relative(file), problems: [] }
    entry.problems.push({ line: e.line + 1, column: e.character + 1, severity: 'error', message: e.message, code: e.code, text: source(file)?.split(/\r?\n/)[e.line] })
    byFile.set(file, entry)
  }
  return [
    'Java language server (Orca plugin): your last edit left new compile errors. This tool call was not run so that you see them first. Fix them, or make the call again to go ahead anyway.',
    '',
    problemsText([...byFile.values()], { scope: 'the project', max: 30, includeWarnings: false }),
  ].join('\n')
}

type Session = { baselines: Map<Hub, Map<string, ErrorEntry>>; check: Promise<void> | null; version: number; report: string | null; editStartedAt: number }

export type AgentWatchHost = {
  hubs: () => Iterable<Hub>
  /** The workspace folder an agent works in, to give it paths it can use. */
  workspaceOf: (file: string) => Promise<string | null>
  enabled: () => Promise<boolean>
  log: (line: string) => void
  /** Starts the language server of the project `file` is in, in the background (none is running). */
  startFor?: (file: string) => void
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Waits until the server has had the edit's on-disk change and gone quiet. */
async function settle(hub: Hub, since: number): Promise<void> {
  const deadline = since + SETTLE_LIMIT_MS
  while (Date.now() < deadline) {
    await sleep(150)
    if (hub.filesFlushedAt >= since && Date.now() - Math.max(hub.diagnosticsAt, hub.filesFlushedAt) >= QUIET_MS) return
  }
}

export function createAgentWatch(host: AgentWatchHost) {
  const sessions = new Map<string, Session>()
  const sessionOf = (event: ToolEvent) => {
    const key = event.terminalId ?? `${event.agent}:${event.workspaceId ?? ''}`
    let session = sessions.get(key)
    if (!session) {
      session = { baselines: new Map(), check: null, version: 0, report: null, editStartedAt: 0 }
      sessions.set(key, session)
      while (sessions.size > 50) sessions.delete(sessions.keys().next().value!)
    }
    return session
  }
  const hubOf = (file: string) => [...host.hubs()].find((hub) => inside(hub.root, file))

  async function before(event: ToolEvent): Promise<{ deny: string } | void> {
    if (!(await host.enabled())) return
    const session = sessionOf(event)
    // An earlier edit's check that is still running: give it a moment.
    if (session.check) await Promise.race([session.check, sleep(WAIT_IN_HOOK_MS)])
    if (session.report) {
      const report = session.report
      session.report = null
      host.log(`[agent] told ${event.agent} (${event.terminalId ?? '?'}) about new compile errors, instead of running ${event.tool}`)
      return { deny: report }
    }
    const files = editedJavaFiles(event.tool, event.input)
    // The file is written before `after` arrives, and the server may have it by then.
    if (files.length) session.editStartedAt = Date.now()
    for (const file of files) {
      const hub = hubOf(path.resolve(file))
      if (!hub) {
        host.startFor?.(path.resolve(file))
        continue
      }
      // An agent at work keeps its project's server from being stopped as idle.
      hub.idleSince = Date.now()
      if (hub.ready && !session.baselines.has(hub)) session.baselines.set(hub, errorsOf(hub.problems(100_000).files))
    }
  }

  function after(event: ToolEvent): void {
    const session = sessions.get(event.terminalId ?? `${event.agent}:${event.workspaceId ?? ''}`)
    if (!session) return
    const hubs = new Set(editedJavaFiles(event.tool, event.input).map((file) => hubOf(path.resolve(file))).filter((hub): hub is Hub => !!hub && session.baselines.has(hub)))
    if (!hubs.size) return
    const version = ++session.version
    const since = session.editStartedAt || Date.now()
    const check = (async () => {
      await Promise.all([...hubs].map((hub) => settle(hub, since)))
      // A later edit started its own check: that one reports.
      if (version !== session.version) return
      const found: ErrorEntry[] = []
      for (const [hub, baseline] of session.baselines) {
        found.push(...introduced(baseline, errorsOf(hub.problems(100_000).files)))
        session.baselines.delete(hub)
      }
      host.log(`[agent] ${event.agent} edited ${[...hubs].map((h) => path.basename(h.root)).join(', ')}: ${found.length} new compile error(s) after ${Date.now() - since} ms`)
      if (!found.length) return
      const sample = fileURLToPath(found[0].uri)
      const workspace = await host.workspaceOf(sample).catch(() => null)
      const texts = new Map<string, string | undefined>()
      const source = (file: string) => {
        if (!texts.has(file)) {
          try {
            texts.set(file, readFileSync(file, 'utf8'))
          } catch {
            texts.set(file, undefined)
          }
        }
        return texts.get(file)
      }
      session.report = reportText(found, (file) => (workspace && inside(workspace, file) ? path.relative(workspace, file).split(path.sep).join('/') : file), source)
    })().finally(() => {
      if (session.check === check) session.check = null
    })
    session.check = check
  }

  return { before, after }
}
