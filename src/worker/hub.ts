import { existsSync, statSync, watch, type FSWatcher } from 'node:fs'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { APPLY_EDITS, PROBLEMS, FILES_CHANGED, REVEAL, SAVE_ACTIONS, STATUS, type JsonRpcId, type LspMessage, type Range, type StatusParams } from '../protocol'
import { applyContentChanges, applyTextEdits, fileOps, type TextEdit } from './edits'
import { JdtlsProcess } from './jdtls'
import { addLombokMembers } from './lombokOutline'
import { dataDir, describeRuntime, javaSettings, launchKey, serverArgs, settingAt, type Runtime } from './runtime'
import { messages, t } from '../i18n'
import { NEEDS_IMPORT } from './agentQuery'
import { markUsed } from './dataDirs'

/** For agents: what a lightweight (syntax-only) server answers and what it cannot. */
const LIGHTWEIGHT_ANSWERS = 'it answers definition, hover and outline only, with no compile errors, references, callers, implementations, type hierarchy or symbol search.'

const M = messages({
  lightweightLabel: { en: 'Java (lightweight)', zh: 'Java（輕量）' },
  ready: { en: '{0} ready', zh: '{0} 就緒' },
  starting: { en: 'Starting Java language server…', zh: '正在啟動 Java 語言伺服器…' },
  startingShort: { en: 'Starting…', zh: '啟動中…' },
  working: { en: 'Working', zh: '處理中' },
  project: { en: 'Project: {0}', zh: '專案：{0}' },
  stoppedWithCode: {
    en: 'Java language server stopped (exit {0}). Use "Java: Restart Language Server" or reopen the file.',
    zh: 'Java 語言伺服器已停止（exit {0}）。請用「Java: Restart Language Server」或重新開啟檔案。',
  },
  stopped: { en: 'Java language server stopped', zh: 'Java 語言伺服器已停止' },
  failedToStart: { en: 'Java language server failed to start', zh: 'Java 語言伺服器啟動失敗' },
  serverError: { en: 'Java language server error', zh: 'Java 語言伺服器發生錯誤' },
  editFailed: { en: 'Could not apply the edit: {0}', zh: '無法套用編輯：{0}' },
  editNotApplied: { en: 'the edit was not applied', zh: '編輯沒有套用' },
  cannotRead: { en: 'cannot read {0}', zh: '無法讀取 {0}' },
  timedOut: { en: '{0} timed out', zh: '{0} 逾時' },
  notAttached: { en: 'This tab is not attached', zh: '這個分頁還沒有連上 Java 語言伺服器' },
})

// One JDT LS per project root, shared by every editor tab showing a file of that project.
//
// Each tab runs Monaco's own LSP client, which believes it owns a server: it sends `initialize`
// (with rootUri null), lower-cases every URI, and expects its own request ids back. The hub sits
// between them and the real server:
//   - answers `initialize` once with the real project root, then replays the result to later tabs
//   - remaps request ids per tab, and routes responses / diagnostics back to the right tab
//   - restores the on-disk case of URIs (JDT on Windows cannot find `userdata.java`)
//   - answers server->client requests (configuration, progress, registration) itself
//   - applies workspace edits: the asking tab's own file in that tab, other open files in their
//     tabs, closed files on disk (Monaco's client can only edit models it has)
//   - folds JDT LS status / progress into one `orca-java/status` notification for the tabs

type Panel = {
  id: string
  queue: LspMessage[]
  waiter: ((messages: LspMessage[]) => void) | null
  /** The one file this tab edits; other models it has are read-only previews. */
  primary: string
  uris: Set<string>
  lastActive: number
  closeTimer: ReturnType<typeof setTimeout> | null
}

const POLL_HOLD_MS = 25_000
const CLOSE_GRACE_MS = 20_000
const WATCH_DEBOUNCE_MS = 300
/** Lightweight mode tells the syntax server about at most this many source files. */
const PRIME_MAX_FILES = 20_000

/** Files JDT LS has to hear about when they change on disk (git checkout, other editors, agents). */
const WATCHED_NAMES = new Set(['pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts', 'gradle.properties', '.classpath', '.project', '.factorypath'])
const IGNORED_DIRS = new Set(['target', 'build', 'out', 'bin', 'node_modules', '.git', '.gradle', '.idea', '.vscode', '.orca', '.settings'])

function watchedPath(relative: string): boolean {
  const parts = relative.split(/[\\/]/)
  if (parts.slice(0, -1).some((part) => IGNORED_DIRS.has(part))) return false
  const name = parts[parts.length - 1]
  return name.endsWith('.java') || WATCHED_NAMES.has(name)
}

export type PollResult = { messages: LspMessage[]; detached?: boolean }

/** How monaco's `Uri.parse(u).toString(true)` spells a file URI: unescaped, lower-case drive. */
export function monacoForm(uri: string): string {
  let decoded = uri
  try {
    decoded = decodeURIComponent(uri)
  } catch {}
  return decoded.replace(/^file:\/+([A-Za-z]):/, (_m, drive: string) => `file:///${drive.toLowerCase()}:`)
}

/** Comparison key for a file URI: Monaco lower-cases and leaves spaces unescaped, Node escapes. */
export function uriKey(uri: string): string {
  let decoded = uri
  try {
    decoded = decodeURIComponent(uri)
  } catch {}
  return decoded.replace(/^file:\/+/i, 'file:///').toLowerCase()
}

export class Hub {
  readonly rootUri: string
  private proc: JdtlsProcess | null = null
  private settings: Record<string, any> = {}
  private runtime: Runtime | null = null
  private closed = false
  private exited: Promise<void> | null = null
  private nextId = 1
  private readonly pending = new Map<number, { panel: string | null; id: JsonRpcId; method: string; uri?: string; resolve?: (message: LspMessage) => void }>()
  /** Code actions whose edit reaches beyond the asking tab, held back until one is chosen. */
  private readonly stashed = new Map<string, any>()
  private stashSeq = 0
  private readonly panels = new Map<string, Panel>()
  private readonly canonical = new Map<string, string>()
  /** Tabs holding each open document, in opening order; the first one owns the server copy. */
  private readonly holders = new Map<string, string[]>()
  private readonly lastDiagnostics = new Map<string, LspMessage>()
  /** The server's copy of each open document: its version and text. */
  private readonly docs = new Map<string, { version: number; text: string }>()
  private revalidateTimer: ReturnType<typeof setTimeout> | null = null
  private problemsTimer: ReturnType<typeof setTimeout> | null = null
  private initResult: any = null
  private initError: LspMessage['error'] | null = null
  private readonly initWaiters: Array<(message: Omit<LspMessage, 'id' | 'jsonrpc'>) => void> = []
  private readonly preInit: LspMessage[] = []
  private initStarted = false
  private status: StatusParams = { text: t(M.starting), state: 'starting' }
  private dead = false
  private everReady = false
  /** What the status bar calls the server. */
  private get label(): string {
    return this.runtime?.lightweight ? t(M.lightweightLabel) : 'Java'
  }

  /** For agents (in English): why answers from this server are limited. */
  limits(): string | null {
    if (!this.runtime?.lightweight) return this.jdkNote
    return this.runtime.untrusted
      ? `Note: the person has not trusted this project in Orca, so its language server runs in lightweight mode (no build import): ${LIGHTWEIGHT_ANSWERS} They can trust it with "Java: Trust Current Workspace" in Orca's command palette.`
      : `Note: the language server runs in lightweight mode (the launchMode setting): no build import, so ${LIGHTWEIGHT_ANSWERS}`
  }

  /** For agents: lightweight mode has no index, so these questions get a reason instead of an error. */
  refuses(command: string): string | null {
    if (!this.runtime?.lightweight || !NEEDS_IMPORT.includes(command)) return null
    const instead = command === 'problems' ? "run the project's own build (Maven or Gradle) to see whether it compiles" : 'search the sources'
    return this.runtime.untrusted
      ? `"${command}" needs the project's build imported, but the person has not trusted this project in Orca, so its language server runs in lightweight mode: ${LIGHTWEIGHT_ANSWERS} Until they trust it ("Java: Trust Current Workspace" in Orca's command palette), ${instead} instead.`
      : `"${command}" needs the project's build imported, but the language server runs in lightweight mode (the launchMode setting): ${LIGHTWEIGHT_ANSWERS} ${instead[0].toUpperCase() + instead.slice(1)} instead.`
  }
  /** For agents: the project needs a newer JDK than the machine has (set by the worker once the server is ready). */
  jdkNote: string | null = null
  /** The client capabilities an agent's question started this server with (no tab yet), as JSON. */
  private agentCapabilities: string | null = null
  private readonly readyWaiters: Array<(ready: boolean) => void> = []
  private watcher: FSWatcher | null = null
  private readonly fileChanges = new Map<string, number>()
  private fileTimer: ReturnType<typeof setTimeout> | null = null
  private settingsTimer: ReturnType<typeof setTimeout> | null = null
  idleSince = Date.now()
  onDead: () => void = () => {}
  /** The hub is going away (restart, idle, plugin unload). */
  onDispose: () => void = () => {}
  /** The project's `.vscode/settings.json` changed on disk. */
  onProjectSettings: () => void = () => {}
  /** Opens a file in an Orca tab (a renamed file that was open). */
  onOpenFile: (file: string) => void = () => {}
  /** Java sources were saved or changed on disk (JDT LS does not compile files open in a tab by itself then). */
  onSourcesChanged: () => void = () => {}
  /** A tab's LSP client said what it supports (kept for servers that agents start without a tab). */
  onClientCapabilities: (capabilities: unknown) => void = () => {}
  /** A tab's client supports other things than an agent-started server was given: restart it for the tab. */
  onCapabilitiesDiffer: () => void = () => {}
  /** The status text or state changed. */
  onStatus: () => void = () => {}

  /**
   * `prepare` resolves how to launch JDT LS for this root (downloading it on first use) and
   * reports progress for the status bar; it runs when the first tab initializes.
   */
  constructor(
    readonly root: string,
    private readonly prepare: (progress: (text: string) => void) => Promise<Runtime>,
    private readonly log: (line: string) => void,
  ) {
    this.rootUri = pathToFileURL(root).href
  }

  /** How this hub launched JDT LS (null before it did). */
  get launch(): string | null {
    return this.runtime ? launchKey(this.runtime, this.root) : null
  }

  /** Lines for the runtime info view. */
  info(): string[] {
    return this.runtime ? describeRuntime(this.runtime, this.root) : [t(M.project, this.root), this.status.text]
  }

  /** New `java.*` settings for a running server (project JDKs and the like; no restart needed). */
  updateSettings(runtime: Runtime): void {
    if (!this.runtime || this.dead) return
    const next = javaSettings(runtime)
    this.runtime = runtime
    if (JSON.stringify(next) === JSON.stringify(this.settings)) return
    this.settings = next
    this.log(`[hub] settings changed for ${this.root}`)
    if (this.initResult) this.proc?.send({ jsonrpc: '2.0', method: 'workspace/didChangeConfiguration', params: { settings: this.settings } })
  }

  private traceCount = 0
  private trace(line: string): void {
    if (this.runtime?.trace && this.traceCount++ < 20_000) this.log(`[trace] ${line}`)
  }

  /** JDT LS extension jars this hub's server loaded (debugger, test runner). */
  get bundles(): string[] {
    return this.runtime?.bundles ?? []
  }

  get testHome(): string | null {
    return this.runtime?.testHome ?? null
  }

  /** A URI as the server spells it (the tabs' form is decoded, with a lower-case drive). */
  serverUri(uri: string): string {
    return this.canonical.get(uriKey(uri)) ?? uri
  }

  /** A URI as the tabs spell it. */
  tabUri(uri: string): string {
    return this.clientUri(uri)
  }

  /** The file a tab edits, as the server spells it. */
  primaryOf(panelId: string): string | null {
    const panel = this.panels.get(panelId)
    return panel ? this.canonical.get(panel.primary) ?? panel.primary : null
  }

  get alive(): boolean {
    return !this.dead
  }

  /** JDT LS has been launched (or is being prepared), by a tab or by an agent's question. */
  get started(): boolean {
    return this.initStarted
  }

  /** The server has finished starting (it may still be building in the background). */
  get ready(): boolean {
    return this.everReady && !this.dead
  }

  /** Runs in lightweight mode because the person has not trusted the project. */
  get untrusted(): boolean {
    return !!this.runtime?.untrusted
  }

  get statusText(): string {
    return this.status.text
  }

  /**
   * Starts JDT LS without a tab, for an agent's question, with the capabilities of the tabs' client
   * (remembered from an earlier tab). A tab that later attaches with other capabilities restarts it.
   */
  startForAgents(capabilities: unknown): void {
    this.idleSince = Date.now()
    if (this.initStarted || this.dead) return
    this.initStarted = true
    this.agentCapabilities = JSON.stringify(capabilities ?? {})
    void this.start(capabilities ?? {})
  }

  /** Resolves true once the server is ready, false if it stops or `timeoutMs` passes first. */
  whenReady(timeoutMs: number): Promise<boolean> {
    if (this.dead) return Promise.resolve(false)
    if (this.everReady) return Promise.resolve(true)
    return new Promise((resolve) => {
      const done = (ready: boolean) => {
        clearTimeout(timer)
        resolve(ready)
      }
      const timer = setTimeout(() => {
        const at = this.readyWaiters.indexOf(done)
        if (at >= 0) this.readyWaiters.splice(at, 1)
        resolve(false)
      }, timeoutMs)
      this.readyWaiters.push(done)
    })
  }

  private flushReady(): void {
    const ready = this.everReady && !this.dead
    for (const waiter of this.readyWaiters.splice(0)) waiter(ready)
  }

  get panelCount(): number {
    return this.panels.size
  }

  /** Records the on-disk spelling of a file URI so lower-cased URIs can be mapped back. */
  remember(uri: string): void {
    this.canonical.set(uriKey(uri), uri)
  }

  attach(panelId: string, uri: string): void {
    this.detach(panelId)
    this.remember(uri)
    this.panels.set(panelId, { id: panelId, primary: uriKey(uri), queue: [], waiter: null, uris: new Set(), lastActive: Date.now(), closeTimer: null })
    this.enqueueStatus(this.panels.get(panelId)!)
    this.enqueue(this.panels.get(panelId)!, { jsonrpc: '2.0', method: PROBLEMS, params: this.problemTotals() })
  }

  /** When the server last published diagnostics, and when on-disk changes were last sent to it. */
  diagnosticsAt = 0
  filesFlushedAt = 0

  /** Errors and warnings in the whole project, as the server last published them. */
  problemTotals(): { errors: number; warnings: number } {
    let errors = 0
    let warnings = 0
    for (const message of this.lastDiagnostics.values()) {
      for (const d of message.params?.diagnostics ?? []) {
        if ((d.severity ?? 1) === 1) errors++
        else if (d.severity === 2) warnings++
      }
    }
    return { errors, warnings }
  }

  /** Every file's current problems (errors, warnings, infos), files with errors first. */
  /** The text of a file as the server has it: an open tab's, else what is on disk. */
  async currentText(file: string): Promise<string | null> {
    return this.docs.get(uriKey(pathToFileURL(file).href))?.text ?? (await readFile(file, 'utf8').catch(() => null))
  }

  problems(limit = 2000): { files: { uri: string; diagnostics: any[] }[]; truncated: boolean } {
    const files: { uri: string; diagnostics: any[]; errors: number }[] = []
    for (const message of this.lastDiagnostics.values()) {
      const diagnostics = ((message.params?.diagnostics ?? []) as any[])
        .filter((d) => (d.severity ?? 1) <= 3)
        .map((d) => ({ range: d.range, severity: d.severity ?? 1, message: d.message, code: d.code, source: d.source }))
      if (!diagnostics.length) continue
      diagnostics.sort((a, b) => a.severity - b.severity || a.range.start.line - b.range.start.line)
      files.push({ uri: this.clientUri(String(message.params.uri)), diagnostics, errors: diagnostics.filter((d) => d.severity === 1).length })
    }
    files.sort((a, b) => b.errors - a.errors || a.uri.localeCompare(b.uri))
    let left = limit
    const out: { uri: string; diagnostics: any[] }[] = []
    for (const file of files) {
      if (left <= 0) break
      out.push({ uri: file.uri, diagnostics: file.diagnostics.slice(0, left) })
      left -= file.diagnostics.length
    }
    return { files: out, truncated: left < 0 || out.length < files.length }
  }

  detach(panelId: string): void {
    const panel = this.panels.get(panelId)
    if (!panel) return
    if (panel.closeTimer) clearTimeout(panel.closeTimer)
    panel.waiter?.([])
    for (const uri of panel.uris) this.closeDocument(uri, panelId)
    for (const [id, origin] of this.pending) if (origin.panel === panelId) this.pending.delete(id)
    this.panels.delete(panelId)
    if (!this.panels.size) this.idleSince = Date.now()
  }

  has(panelId: string): boolean {
    return this.panels.has(panelId)
  }

  /** Tells every tab that shows `uri` to move its cursor; returns how many did. */
  reveal(uri: string, range: Range | null): number {
    const key = uriKey(uri)
    let count = 0
    for (const panel of this.panels.values()) {
      if (panel.uris.has(key)) {
        this.enqueue(panel, { jsonrpc: '2.0', method: REVEAL, params: { range } })
        count++
      }
    }
    return count
  }

  /** A `java.*` setting as the server has it (plugin settings and the project's merged). */
  javaSetting(section: string): any {
    return settingAt(this.settings, section)
  }

  private readonly saveWaiters = new Map<number, (text: string | null) => void>()
  private saveSeq = 0

  /**
   * Save actions for a file about to be saved: the tab that has it organizes imports / cleans up /
   * formats in its own editor (so the tab and the server stay in step) and answers with the text.
   * Null when no tab has the file or it did not answer in time.
   */
  saveActions(file: string, actions: { organize: boolean; format: boolean; ranges?: { start: number; end: number }[] }, timeoutMs: number): Promise<string | null> {
    const key = uriKey(pathToFileURL(file).href)
    const owner = this.panels.get(this.holders.get(key)?.[0] ?? '')
    if (!owner || owner.primary !== key) return Promise.resolve(null)
    const id = ++this.saveSeq
    return new Promise((resolve) => {
      const timer = setTimeout(() => finish(null), timeoutMs)
      const finish = (text: string | null) => {
        clearTimeout(timer)
        this.saveWaiters.delete(id)
        resolve(text)
      }
      this.saveWaiters.set(id, finish)
      this.enqueue(owner, { jsonrpc: '2.0', method: SAVE_ACTIONS, params: { id, ...actions } })
    })
  }

  /** The tab's answer to {@link saveActions}. */
  saveActionsDone(id: number, text: string | null): void {
    this.saveWaiters.get(id)?.(text)
  }

  broadcast(message: LspMessage): number {
    for (const panel of this.panels.values()) this.enqueue(panel, message)
    return this.panels.size
  }

  // ---- frame -> server ------------------------------------------------------------------------

  fromClient(panelId: string, messages: LspMessage[]): boolean {
    const panel = this.panels.get(panelId)
    if (!panel) return false
    panel.lastActive = Date.now()
    for (const message of messages) this.handleClient(panel, message)
    return true
  }

  private handleClient(panel: Panel, message: LspMessage): void {
    const { method } = message
    if (this.runtime?.trace) this.trace(`-> ${method ?? 'response'} ${method === 'textDocument/didChange' ? JSON.stringify(message.params?.contentChanges).slice(0, 160) : JSON.stringify(message.params?.textDocument?.uri ?? message.params?.position ?? '').slice(0, 160)}`)
    const isRequest = method !== undefined && message.id !== undefined && message.id !== null
    if (isRequest) {
      if (method === 'initialize') return this.onInitialize(panel, message)
      if (method === 'shutdown') return this.enqueue(panel, { jsonrpc: '2.0', id: message.id, result: null })
      if (method === 'textDocument/codeAction') this.restoreDiagnostics(message.params)
      const stash = message.params?.data?.orcaJavaStash
      if (method === 'codeAction/resolve' && typeof stash === 'string' && this.stashed.has(stash)) {
        const action = this.stashed.get(stash)
        this.stashed.delete(stash)
        return void this.answerWithEdit(panel, message.id!, method, action)
      }
      const id = this.nextId++
      this.pending.set(id, { panel: panel.id, id: message.id!, method: method!, uri: message.params?.textDocument?.uri })
      return this.toServer({ ...message, id })
    }
    if (method !== undefined) {
      switch (method) {
        case 'initialized':
        case 'exit':
          return
        case 'textDocument/didOpen': {
          const clientUri = String(message.params?.textDocument?.uri ?? '')
          const key = uriKey(clientUri)
          // Peek / references previews are local snapshots: never sync them to the server.
          if (key !== panel.primary) return
          if (panel.uris.has(key)) return
          panel.uris.add(key)
          const holders = this.holders.get(key) ?? []
          holders.push(panel.id)
          this.holders.set(key, holders)
          if (holders.length === 1) {
            this.docs.set(key, { version: Number(message.params?.textDocument?.version ?? 0), text: String(message.params?.textDocument?.text ?? '') })
            return this.toServer(message)
          }
          // Already open in another tab: the server will not publish again until the next edit.
          const diagnostics = this.lastDiagnostics.get(key)
          if (diagnostics) this.enqueue(panel, structuredClone(diagnostics))
          return
        }
        case 'textDocument/didChange': {
          // Every tab of a file gets the same edits through Orca's document sync; only the owner's
          // copy reaches the server, or each edit would be applied once per tab.
          const key = uriKey(String(message.params?.textDocument?.uri ?? ''))
          if (this.holders.get(key)?.[0] === panel.id) {
            const doc = this.docs.get(key)
            if (doc) {
              doc.version = Number(message.params?.textDocument?.version ?? doc.version)
              try {
                doc.text = applyContentChanges(doc.text, message.params?.contentChanges)
              } catch (error) {
                this.log(`[hub] lost track of ${key}: ${(error as Error).message}`)
              }
            }
            this.toServer(message)
          }
          return
        }
        case 'textDocument/didSave':
          this.toServer(message)
          return this.onSourcesChanged()
        case 'textDocument/didClose': {
          const key = uriKey(String(message.params?.textDocument?.uri ?? ''))
          if (panel.uris.delete(key)) this.closeDocument(key, panel.id)
          return
        }
        case '$/cancelRequest': {
          for (const [id, origin] of this.pending) {
            if (origin.panel === panel.id && origin.id === message.params?.id) return this.toServer({ ...message, params: { id } })
          }
          return
        }
        default:
          return this.toServer(message)
      }
    }
    // Responses: the hub answers every server->client request itself, so there are none to route.
  }

  /**
   * Monaco's client sends code action context diagnostics as range + message + severity only, but
   * JDT LS picks its quick fixes by the problem id in `code` / `data`: swap the server's own back in.
   */
  private restoreDiagnostics(params: any): void {
    const sent = params?.context?.diagnostics
    if (!Array.isArray(sent) || !sent.length) return
    const known: any[] = this.lastDiagnostics.get(uriKey(String(params.textDocument?.uri ?? '')))?.params?.diagnostics ?? []
    const same = (a: any, b: any) =>
      a.message === b.message &&
      a.range?.start?.line === b.range?.start?.line &&
      a.range?.start?.character === b.range?.start?.character &&
      a.range?.end?.line === b.range?.end?.line &&
      a.range?.end?.character === b.range?.end?.character
    params.context.diagnostics = sent.map((d: any) => known.find((k) => same(k, d)) ?? d)
  }

  private closeDocument(key: string, panelId: string): void {
    const holders = (this.holders.get(key) ?? []).filter((id) => id !== panelId)
    if (holders.length) return void this.holders.set(key, holders)
    this.holders.delete(key)
    // Diagnostics stay: the Problems view lists closed files too, and the server keeps publishing them.
    this.docs.delete(key)
    this.toServer({ jsonrpc: '2.0', method: 'textDocument/didClose', params: { textDocument: { uri: this.canonical.get(key) ?? key } } })
  }

  private toServer(message: LspMessage): void {
    if (this.dead) return
    this.rewriteUris(message.params, (uri) => this.canonical.get(uriKey(uri)), true)
    if (!this.initResult) {
      this.preInit.push(message)
      return
    }
    this.proc!.send(message)
  }

  /** Rewrites every file `uri` / `targetUri` in place where `map` knows a replacement. */
  private rewriteUris(value: any, map: (uri: string) => string | undefined, withJdt = false): void {
    if (!value || typeof value !== 'object') return
    if (Array.isArray(value)) {
      for (const item of value) this.rewriteUris(item, map, withJdt)
      return
    }
    for (const key of Object.keys(value)) {
      const item = value[key]
      if (typeof item === 'string' && (key === 'uri' || key === 'targetUri') && (item.startsWith('file:') || (withJdt && item.startsWith('jdt:')))) {
        value[key] = map(item) ?? item
      } else if (key === 'sourceUris' && Array.isArray(item)) {
        // java/move and java/getMoveDestinations name their files this way.
        value[key] = item.map((uri) => (typeof uri === 'string' ? map(uri) ?? uri : uri))
      } else if (item && typeof item === 'object') {
        this.rewriteUris(item, map, withJdt)
      }
    }
  }

  private onInitialize(panel: Panel, message: LspMessage): void {
    const capabilities = message.params?.capabilities ?? {}
    this.onClientCapabilities(capabilities)
    if (this.agentCapabilities !== null && this.agentCapabilities !== JSON.stringify(capabilities)) {
      // Started for an agent with what an earlier tab supported (or a default): this tab's client
      // differs, and JDT LS shapes completions and code actions by it. Restart for the tab, once.
      this.agentCapabilities = null
      this.log(`[hub] a tab's client differs from the one the server for ${this.root} was started with: restarting`)
      this.onCapabilitiesDiffer()
      return
    }
    const reply = (answer: Omit<LspMessage, 'id' | 'jsonrpc'>) => this.enqueue(panel, { jsonrpc: '2.0', id: message.id, ...answer })
    if (this.initResult) return reply({ result: this.initResult })
    if (this.initError) return reply({ error: this.initError })
    this.initWaiters.push(reply)
    if (this.initStarted) return
    this.initStarted = true
    void this.start(capabilities)
  }

  private async start(clientCapabilities: any): Promise<void> {
    let runtime: Runtime
    try {
      runtime = await this.prepare((text) => {
        if (!this.closed) this.setStatus({ text, state: 'starting' })
      })
    } catch (error) {
      const message = String((error as Error)?.message ?? error)
      this.log(`[hub] cannot start JDT LS for ${this.root}: ${message}`)
      this.dead = true
      this.setStatus({ text: message, state: 'error' })
      this.finishInit(null, { code: -32099, message })
      this.flushReady()
      this.onDead()
      return
    }
    if (this.closed) return
    this.runtime = runtime
    this.settings = javaSettings(runtime)
    const args = serverArgs(runtime, this.root)
    if (runtime.lightweight) {
      // The syntax server rebuilds its workspace in a second, but one left by a server that was killed
      // (Orca quit, the plugin reloaded) has lost its source folders: names in other files no longer resolve.
      const dir = dataDir(runtime, this.root)
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch((error) => this.log(`[hub] could not clear ${dir}: ${error}`))
      if (this.closed) return
    }
    await markUsed(dataDir(runtime, this.root), this.root).catch((error) => this.log(`[hub] could not mark ${this.root}'s workspace as used: ${error}`))
    if (this.closed) return
    this.log(`[hub] starting JDT LS for ${this.root}: ${describeRuntime(runtime, this.root).slice(1, 4).join(' | ')}`)
    this.setStatus({ text: t(M.starting), state: 'starting' })
    const proc = new JdtlsProcess(runtime.java, args, this.root, this.log)
    this.proc = proc
    this.exited = new Promise((resolve) => {
      proc.onExitSettled = resolve
    })
    proc.onMessage = (message) => this.fromServer(message)
    proc.onExit = (code) => {
      this.log(`[hub] JDT LS for ${this.root} exited (${code})`)
      this.dead = true
      this.watcher?.close()
      if (!this.closed) this.setStatus({ text: t(M.stoppedWithCode, code), state: 'error' })
      for (const [, origin] of this.pending) {
        const panel = origin.panel ? this.panels.get(origin.panel) : null
        if (panel) this.enqueue(panel, { jsonrpc: '2.0', id: origin.id, error: { code: -32099, message: t(M.stopped) } })
      }
      this.pending.clear()
      if (!this.initResult) this.finishInit(null, { code: -32099, message: t(M.failedToStart) })
      this.flushReady()
      this.onDead()
    }
    const capabilities = withoutDynamicRegistration(clientCapabilities)
    capabilities.workspace = {
      ...capabilities.workspace,
      configuration: true,
      workspaceFolders: true,
      applyEdit: true,
      workspaceEdit: { documentChanges: true, resourceOperations: ['create', 'rename', 'delete'], failureHandling: 'textOnlyTransactional', normalizesLineEndings: true },
    }
    capabilities.window = { ...capabilities.window, workDoneProgress: true }
    const id = this.nextId++
    this.pending.set(id, { panel: null, id: null, method: 'initialize' })
    proc.send({
      jsonrpc: '2.0',
      id,
      method: 'initialize',
      params: {
        processId: process.pid,
        clientInfo: { name: 'Orca Java (JDT LS)' },
        rootUri: this.rootUri,
        rootPath: this.root,
        workspaceFolders: [{ uri: this.rootUri, name: path.basename(this.root) }],
        capabilities,
        initializationOptions: {
          bundles: runtime.bundles,
          workspaceFolders: [this.rootUri],
          settings: this.settings,
          extendedClientCapabilities: {
            progressReportProvider: true,
            classFileContentsSupport: true,
            // The tab implements these client commands (src/editor/javaCommands.ts):
            // source actions that ask which fields / methods, and refactorings that follow up.
            generateToStringPromptSupport: true,
            hashCodeEqualsPromptSupport: true,
            advancedGenerateAccessorsSupport: true,
            generateConstructorsPromptSupport: true,
            generateDelegateMethodsPromptSupport: true,
            overrideMethodsPromptSupport: true,
            advancedExtractRefactoringSupport: true,
            inferSelectionSupport: ['extractMethod', 'extractVariable', 'extractField'],
            moveRefactoringSupport: true,
            moveRefactoringConfirmationSupport: true,
            inlineRefactoringConfirmationSupport: true,
            advancedIntroduceParameterRefactoringSupport: true,
            extractInterfaceSupport: true,
          },
        },
        trace: 'off',
      },
    })
  }

  private finishInit(result: any, error: LspMessage['error'] | null): void {
    if (error) this.initError = error
    else this.initResult = result
    if (result) {
      if (!this.proc) return
      this.proc.send({ jsonrpc: '2.0', method: 'initialized', params: {} })
      this.proc.send({ jsonrpc: '2.0', method: 'workspace/didChangeConfiguration', params: { settings: this.settings } })
      this.watchFiles()
      for (const message of this.preInit.splice(0)) this.proc.send(message)
      if (this.runtime?.lightweight) this.primed = this.primeSources()
    }
    for (const reply of this.initWaiters.splice(0)) reply(error ? { error } : { result })
  }

  /** Lightweight mode: done once the syntax server has been told about the project's sources. */
  private primed: Promise<void> = Promise.resolve()

  /**
   * The syntax server links the source folders but knows only the files it has been asked about, so a
   * name declared in another file does not resolve. Opening one file creates its project; reporting
   * every source file as created then makes the rest known.
   */
  private async primeSources(): Promise<void> {
    const files: string[] = []
    const walk = async (dir: string) => {
      if (files.length >= PRIME_MAX_FILES) return
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
      for (const entry of entries) {
        if (entry.isDirectory()) {
          if (!IGNORED_DIRS.has(entry.name) && !entry.name.startsWith('.')) await walk(path.join(dir, entry.name))
        } else if (entry.name.endsWith('.java') && files.length < PRIME_MAX_FILES) files.push(path.join(dir, entry.name))
      }
    }
    await walk(this.root)
    if (!files.length || this.dead) return
    try {
      await this.request('textDocument/documentSymbol', { textDocument: { uri: pathToFileURL(files[0]).href } }, 60_000)
    } catch {
      return
    }
    if (this.dead) return
    this.trace(`-> didChangeWatchedFiles ${files.length} sources (lightweight)`)
    this.proc?.send({ jsonrpc: '2.0', method: 'workspace/didChangeWatchedFiles', params: { changes: files.map((f) => ({ uri: pathToFileURL(f).href, type: 1 })) } })
    // JDT LS adds them in a job of its own, with nothing to wait on: give it a moment.
    await new Promise((resolve) => setTimeout(resolve, Math.min(8000, 800 + files.length / 2)))
  }

  /** Forwards on-disk changes of sources and build files as workspace/didChangeWatchedFiles. */
  private watchFiles(): void {
    try {
      this.watcher = watch(this.root, { recursive: true }, (event, filename) => {
        if (filename && filename.split(/[\\/]/).join('/') === '.vscode/settings.json') {
          if (this.settingsTimer) clearTimeout(this.settingsTimer)
          this.settingsTimer = setTimeout(() => this.onProjectSettings(), 500)
          return
        }
        if (!filename || !watchedPath(filename)) return
        const file = path.join(this.root, filename)
        // 1 created, 2 changed, 3 deleted. fs.watch reports creation and deletion as 'rename'.
        const type = !existsSync(file) ? 3 : event === 'rename' ? 1 : 2
        const uri = pathToFileURL(file).href
        const previous = this.fileChanges.get(uri)
        this.fileChanges.set(uri, previous === 1 && type === 2 ? 1 : type)
        this.fileTimer ??= setTimeout(() => this.flushFileChanges(), WATCH_DEBOUNCE_MS)
      })
      this.watcher.on('error', (error) => this.log(`[hub] file watching stopped for ${this.root}: ${error.message}`))
    } catch (error) {
      this.log(`[hub] cannot watch ${this.root}: ${(error as Error).message}`)
    }
  }

  private flushFileChanges(): void {
    this.fileTimer = null
    if (this.dead || !this.fileChanges.size) return
    const changes = [...this.fileChanges].map(([uri, type]) => ({ uri, type }))
    this.fileChanges.clear()
    this.filesFlushedAt = Date.now()
    this.trace(`-> didChangeWatchedFiles ${changes.length}: ${changes.slice(0, 3).map((c) => c.type + ' ' + path.basename(c.uri)).join(', ')}`)
    this.proc?.send({ jsonrpc: '2.0', method: 'workspace/didChangeWatchedFiles', params: { changes } })
    if (changes.some((c) => /\.java$/i.test(c.uri))) this.onSourcesChanged()
    // Tabs drop their read-only previews of these files, so peeks show the new content.
    const uris = changes.map((c) => monacoForm(c.uri))
    for (const panel of this.panels.values()) this.enqueue(panel, { jsonrpc: '2.0', method: FILES_CHANGED, params: { uris } })
    // JDT LS rebuilds, but rechecks open files only when one of them is edited: nudge them.
    if (this.revalidateTimer) clearTimeout(this.revalidateTimer)
    this.revalidateTimer = setTimeout(() => this.revalidateOpenDocuments(), 1500)
  }

  /**
   * For a question asked right after files changed on disk (an agent's edit): send the pending
   * changes now instead of after the debounce; with `build`, when files changed lately, also wait
   * for the incremental build and the open files' recheck, so the problems are the new ones.
   */
  async settle(build: boolean): Promise<void> {
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
    await this.primed
    // fs.watch reports a write a moment after it.
    await sleep(build ? 150 : 80)
    if (this.fileTimer) {
      clearTimeout(this.fileTimer)
      this.flushFileChanges()
    }
    if (!build || this.dead || Date.now() - this.filesFlushedAt > 60_000) return
    // JDT LS refreshes the changed files in a job of its own; a build before that sees the old
    // files (or reports a deleted one as unreadable).
    await sleep(Math.max(0, this.filesFlushedAt + 600 - Date.now()))
    await this.request('java/buildWorkspace', false, 120_000).catch(() => {})
    if (this.revalidateTimer) {
      clearTimeout(this.revalidateTimer)
      this.revalidateOpenDocuments()
    }
    // The diagnostics arrive as notifications afterwards: wait until they have been quiet a while.
    const until = Date.now() + 8000
    await sleep(300)
    while (Date.now() < until && Date.now() - this.diagnosticsAt < 700) await sleep(100)
  }

  /** An empty edit makes JDT LS reconcile each open document against the changed files. */
  private revalidateOpenDocuments(): void {
    this.revalidateTimer = null
    if (this.dead) return
    for (const [key, { version }] of this.docs) {
      const uri = this.canonical.get(key)
      if (!uri) continue
      this.proc?.send({
        jsonrpc: '2.0',
        method: 'textDocument/didChange',
        params: { textDocument: { uri, version }, contentChanges: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, text: '' }] },
      })
    }
  }

  // ---- workspace edits -----------------------------------------------------------------------

  /** True when every part of `edit` is a text edit of the tab's own file. */
  private onlyEditsPrimary(panel: Panel, edit: any): boolean {
    return fileOps(edit).every((op) => op.kind === 'edit' && uriKey(op.uri) === panel.primary)
  }

  /**
   * Code actions that come with their edit (not resolved later) and reach other files: hold the
   * edit back and let Monaco resolve the action when it is chosen, so the hub applies it then.
   */
  private stashWideActions(panel: Panel, actions: any[]): void {
    for (const action of actions) {
      if (!action?.edit || this.onlyEditsPrimary(panel, action.edit)) continue
      const id = `a${++this.stashSeq}`
      this.stashed.set(id, { ...action })
      if (this.stashed.size > 300) this.stashed.delete(this.stashed.keys().next().value!)
      delete action.edit
      action.data = { ...(typeof action.data === 'object' ? action.data : {}), orcaJavaStash: id }
    }
  }

  /** Applies the parts of a rename / resolved code action that Monaco cannot, then answers the tab. */
  private async answerWithEdit(panel: Panel, id: JsonRpcId, method: string, result: any): Promise<void> {
    const edit = method === 'textDocument/rename' ? result : result?.edit
    let answer = result
    if (edit && !this.onlyEditsPrimary(panel, edit)) {
      try {
        const applied = await this.applyWorkspaceEdit(edit, panel)
        if (!applied.applied) throw new Error(applied.failureReason ?? t(M.editNotApplied))
        const primaryUri = monacoForm(this.canonical.get(panel.primary) ?? panel.primary)
        const own = applied.keep.length ? { changes: { [primaryUri]: applied.keep } } : { changes: {} }
        answer = method === 'textDocument/rename' ? own : { ...result, edit: own }
      } catch (error) {
        this.log(`[hub] ${method} edit failed: ${(error as Error).message}`)
        return this.enqueue(panel, { jsonrpc: '2.0', id, error: { code: -32803, message: t(M.editFailed, (error as Error).message) } })
      }
    }
    this.enqueue(panel, { jsonrpc: '2.0', id, result: answer })
  }

  /**
   * Applies a WorkspaceEdit. Text edits of `asker`'s own file are returned for that tab to apply;
   * other open files are edited in the tab that owns them (they become unsaved changes, as in any
   * editor); closed files, created, renamed and deleted files are written to disk. The file watcher
   * then tells JDT LS.
   */
  private async applyWorkspaceEdit(edit: any, asker: Panel | null): Promise<{ applied: boolean; keep: TextEdit[]; failureReason?: string }> {
    const ops = fileOps(edit)
    const renamed = new Set(ops.flatMap((op) => (op.kind === 'rename' ? [uriKey(op.oldUri)] : [])))
    const disk = new Map<string, { file: string; text: string | null; recursive?: boolean }>()
    const inTabs = new Map<string, TextEdit[]>()
    const keep: TextEdit[] = []
    const reopen: string[] = []
    const fileOf = (uri: string) => fileURLToPath(this.canonical.get(uriKey(uri)) ?? uri)
    const exists = (key: string, file: string) => (disk.has(key) ? disk.get(key)!.text !== null : existsSync(file))
    const load = async (key: string, file: string): Promise<string | null> =>
      disk.has(key) ? disk.get(key)!.text : this.docs.get(key)?.text ?? (await readFile(file, 'utf8').catch(() => null))

    for (const op of ops) {
      if (op.kind === 'edit') {
        const key = uriKey(op.uri)
        if (!renamed.has(key) && !disk.has(key)) {
          if (asker && key === asker.primary) {
            keep.push(...op.edits)
            continue
          }
          if (this.holders.get(key)?.length) {
            inTabs.set(key, [...(inTabs.get(key) ?? []), ...op.edits])
            continue
          }
        }
        const file = fileOf(op.uri)
        const text = await load(key, file)
        if (text === null) return { applied: false, keep, failureReason: t(M.cannotRead, file) }
        disk.set(key, { file, text: applyTextEdits(text, op.edits) })
      } else if (op.kind === 'create') {
        const key = uriKey(op.uri)
        const file = fileOf(op.uri)
        if (exists(key, file) && (op.ignoreIfExists || !op.overwrite)) continue
        disk.set(key, { file, text: '' })
        this.remember(pathToFileURL(file).href)
        // A file a quick fix or refactoring creates opens in a tab.
        if (asker) reopen.push(file)
      } else if (op.kind === 'rename') {
        const oldKey = uriKey(op.oldUri)
        const oldFile = fileOf(op.oldUri)
        const newKey = uriKey(op.newUri)
        const newFile = fileOf(op.newUri)
        if (exists(newKey, newFile) && (op.ignoreIfExists || !op.overwrite)) continue
        const text = await load(oldKey, oldFile)
        if (text === null) return { applied: false, keep, failureReason: t(M.cannotRead, oldFile) }
        disk.set(newKey, { file: newFile, text })
        disk.set(oldKey, { file: oldFile, text: null })
        this.remember(pathToFileURL(newFile).href)
        if (this.holders.get(oldKey)?.length) reopen.push(newFile)
      } else {
        const key = uriKey(op.uri)
        const file = fileOf(op.uri)
        if (!exists(key, file) && op.ignoreIfNotExists) continue
        const directory = existsSync(file) && statSync(file).isDirectory()
        disk.set(key, { file, text: null, recursive: directory && op.recursive })
      }
    }

    for (const { file, text, recursive } of disk.values()) {
      if (text === null) {
        await rm(file, { force: true, recursive: !!recursive })
      } else {
        await mkdir(path.dirname(file), { recursive: true })
        await writeFile(file, text, 'utf8')
      }
    }
    for (const [key, edits] of inTabs) {
      const owner = this.panels.get(this.holders.get(key)![0])
      if (owner) this.enqueue(owner, { jsonrpc: '2.0', method: APPLY_EDITS, params: { uri: monacoForm(this.canonical.get(key) ?? key), edits } })
    }
    for (const file of reopen) this.onOpenFile(file)
    const written = [...disk.values()].map((d) => path.basename(d.file) + (d.text === null ? ' (deleted)' : ''))
    this.log(`[hub] workspace edit: ${keep.length} edit(s) in the asking tab, ${inTabs.size} open file(s), on disk: ${written.join(', ') || 'none'}`)
    return { applied: true, keep: asker && renamed.has(asker.primary) ? [] : keep }
  }

  // ---- server -> frame ------------------------------------------------------------------------

  private fromServer(message: LspMessage): void {
    const hasId = message.id !== undefined && message.id !== null
    if (hasId && message.method === undefined) {
      const origin = this.pending.get(message.id as number)
      if (!origin) return
      this.pending.delete(message.id as number)
      if (origin.resolve) return origin.resolve(message)
      if (origin.method === 'initialize' && origin.panel === null) {
        return this.finishInit(message.result, message.error ?? null)
      }
      const panel = this.panels.get(origin.panel!)
      this.trace(`<- ${origin.method} ${message.error ? 'ERROR ' + JSON.stringify(message.error).slice(0, 300) : JSON.stringify(message.result ?? null).length + ' bytes'}${origin.method === 'textDocument/codeAction' && Array.isArray(message.result) ? ' ' + JSON.stringify(message.result.map((a: any) => [a.title, a.kind, !!a.edit, a.command?.command ?? null])).slice(0, 1200) : ''}`)
      if (!panel) return
      if (!message.error && message.result && (origin.method === 'textDocument/rename' || origin.method === 'codeAction/resolve')) {
        return void this.answerWithEdit(panel, origin.id, origin.method, message.result)
      }
      if (!message.error && origin.method === 'textDocument/codeAction' && Array.isArray(message.result)) this.stashWideActions(panel, message.result)
      if (!message.error && origin.method === 'textDocument/documentSymbol') this.withLombok(origin.uri, message.result)
      this.enqueue(panel, { ...message, id: origin.id })
      return
    }
    if (hasId) return this.onServerRequest(message)
    this.onServerNotification(message)
  }

  private reply(id: JsonRpcId, result: any): void {
    this.proc?.send({ jsonrpc: '2.0', id, result })
  }

  private onServerRequest(message: LspMessage): void {
    switch (message.method) {
      case 'workspace/configuration':
        return this.reply(message.id!, (message.params?.items ?? []).map((item: any) => settingAt(this.settings, item.section)))
      case 'workspace/applyEdit':
        return void this.applyWorkspaceEdit(message.params?.edit, null).then(
          (result) => this.reply(message.id!, { applied: result.applied, ...(result.failureReason ? { failureReason: result.failureReason } : {}) }),
          (error) => this.reply(message.id!, { applied: false, failureReason: String(error?.message ?? error) }),
        )
      case 'window/showMessageRequest':
        this.log(`[jdtls] ${message.params?.message ?? ''}`)
        return this.reply(message.id!, null)
      default:
        // window/workDoneProgress/create, client/(un)registerCapability, */refresh, ...
        return this.reply(message.id!, null)
    }
  }

  private onServerNotification(message: LspMessage): void {
    const params = message.params ?? {}
    switch (message.method) {
      case 'textDocument/publishDiagnostics': {
        const key = uriKey(String(params.uri ?? ''))
        this.lastDiagnostics.set(key, message)
        this.diagnosticsAt = Date.now()
        this.trace(`<- diagnostics ${params.uri} (${params.diagnostics?.length ?? 0}) open=${[...this.panels.values()].some((p) => p.uris.has(key))}`)
        for (const panel of this.panels.values()) if (panel.uris.has(key)) this.enqueue(panel, message)
        // A build publishes for many files at once: tell the tabs the new totals once it settles.
        if (this.problemsTimer) clearTimeout(this.problemsTimer)
        this.problemsTimer = setTimeout(() => {
          this.problemsTimer = null
          this.broadcast({ jsonrpc: '2.0', method: PROBLEMS, params: this.problemTotals() })
        }, 400)
        return
      }
      case 'language/status': {
        const type = String(params.type ?? '')
        if (type === 'ServiceReady' || type === 'Started') {
          this.everReady = true
          return this.setStatus({ text: t(M.ready, this.label), state: 'ready' })
        }
        if (type === 'Error') return this.setStatus({ text: String(params.message ?? t(M.serverError)), state: 'error' })
        if (type === 'Starting' && this.status.state !== 'ready') return this.setStatus({ text: String(params.message ?? t(M.startingShort)), state: 'starting' })
        return
      }
      case 'language/progressReport': {
        // After the first ServiceReady, background builds keep the "ready" dot and only change the text.
        const settled = this.everReady ? 'ready' : 'importing'
        if (params.complete) return this.setStatus({ text: this.everReady ? t(M.ready, this.label) : this.status.text, state: settled })
        const percent = params.totalWork ? ` ${Math.round((100 * (params.workDone ?? 0)) / params.totalWork)}%` : ''
        return this.setStatus({ text: `${this.everReady ? `${this.label} · ` : ''}${params.task ?? t(M.working)}${percent}`, state: settled })
      }
      case 'window/showMessage':
      case 'window/logMessage':
        if (params.type === 1) this.log(`[jdtls] ${String(params.message ?? '').slice(0, 800)}`)
        return
      default:
        return
    }
  }

  /** A message of the worker's own (a JDK download) in every tab's status bar; `null` puts the server's state back. */
  notice(text: string | null, error = false): void {
    if (text !== null) return this.setStatus({ text, state: error ? 'error' : this.everReady ? 'ready' : this.status.state })
    if (this.everReady) this.setStatus({ text: t(M.ready, this.label), state: 'ready' })
  }

  private setStatus(status: StatusParams): void {
    if (status.text === this.status.text && status.state === this.status.state) return
    this.status = status
    for (const panel of this.panels.values()) this.enqueueStatus(panel)
    if (status.state === 'ready') this.flushReady()
    this.onStatus()
  }

  private enqueueStatus(panel: Panel): void {
    panel.queue = panel.queue.filter((message) => message.method !== STATUS)
    this.enqueue(panel, { jsonrpc: '2.0', method: STATUS, params: this.status })
  }

  private enqueue(panel: Panel, message: LspMessage): void {
    // Monaco matches synced documents case-insensitively, but peek / preview models by exact URI:
    // hand it the URI its own model has, i.e. the on-disk spelling with a lower-case drive.
    const toClient = (uri: string) => this.clientUri(uri)
    this.rewriteUris(message.params, toClient, true)
    this.rewriteUris(message.result, toClient, true)
    panel.queue.push(message)
    if (panel.waiter) {
      const waiter = panel.waiter
      panel.waiter = null
      waiter(panel.queue.splice(0))
    }
  }

  private clientUri(uri: string): string {
    // The tab gets a decoded, lower-case-drive form (and jdt:// URIs are case-sensitive): keep the
    // server's own spelling of everything it mentions for the way back.
    if (!this.canonical.has(uriKey(uri))) this.canonical.set(uriKey(uri), uri)
    return monacoForm(this.canonical.get(uriKey(uri)) ?? uri)
  }

  /**
   * A request a tab makes outside its LSP client (symbol search, call / type hierarchy, client commands),
   * with URIs translated both ways like the client's own traffic.
   */
  async query(method: string, params: unknown, timeoutMs = 20_000): Promise<any> {
    const result = await this.request(method, params, timeoutMs)
    this.rewriteUris(result, (uri) => this.clientUri(uri), true)
    if (method === 'textDocument/documentSymbol') await this.withLombok((params as any)?.textDocument?.uri, result)
    return result
  }

  /** Adds the members Lombok generates to a file's outline: an open tab's text, else the file on disk (src/worker/lombokOutline.ts). */
  private async withLombok(uri: unknown, symbols: unknown): Promise<void> {
    if (typeof uri !== 'string' || !Array.isArray(symbols) || !symbols.length || !('selectionRange' in symbols[0])) return
    const text = this.docs.get(uriKey(uri))?.text ?? (uri.startsWith('file:') ? await Promise.resolve().then(() => readFile(fileURLToPath(uri), 'utf8')).catch(() => null) : null)
    if (!text) return
    try {
      addLombokMembers(symbols, text)
    } catch (error) {
      this.log(`[hub] lombok outline: ${(error as Error).message}`)
    }
  }

  /** Long-poll: resolves as soon as the tab has messages, or empty after POLL_HOLD_MS. */
  poll(panelId: string, signal: AbortSignal): Promise<PollResult> {
    const panel = this.panels.get(panelId)
    if (!panel) return Promise.resolve({ messages: [], detached: true })
    if (panel.closeTimer) clearTimeout(panel.closeTimer)
    panel.closeTimer = null
    const settle = (resolve: (result: PollResult) => void, messages: LspMessage[]) => {
      // If the tab never asks again, it is gone: close its documents after a grace period.
      if (this.panels.get(panelId) === panel) panel.closeTimer = setTimeout(() => this.detach(panelId), CLOSE_GRACE_MS)
      // close() took the tab away: it should attach again (to the hub that replaces this one).
      resolve(this.closed ? { messages, detached: true } : { messages })
    }
    if (panel.queue.length) return new Promise((resolve) => settle(resolve, panel.queue.splice(0)))
    return new Promise((resolve) => {
      const done = (messages: LspMessage[]) => {
        clearTimeout(timer)
        settle(resolve, messages)
      }
      const timer = setTimeout(() => {
        if (panel.waiter === done) panel.waiter = null
        settle(resolve, [])
      }, POLL_HOLD_MS)
      panel.waiter = done
      signal.addEventListener(
        'abort',
        () => {
          if (panel.waiter === done) {
            panel.waiter = null
            done([])
          }
        },
        { once: true },
      )
    })
  }

  /** A request of the hub's own to the server (not on behalf of a tab's client). */
  request(method: string, params: unknown, timeoutMs = 20_000): Promise<any> {
    return new Promise((resolve, reject) => {
      if (this.dead) return reject(new Error(t(M.stopped)))
      const id = this.nextId++
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(t(M.timedOut, method)))
      }, timeoutMs)
      this.pending.set(id, {
        panel: null,
        id: null,
        method,
        resolve: (message) => {
          clearTimeout(timer)
          if (message.error) reject(new Error(message.error.message))
          else resolve(message.result)
        },
      })
      this.toServer({ jsonrpc: '2.0', id, method, params })
    })
  }

  /**
   * A request a tab makes for one of JDT LS's client commands, whose result (or its
   * `editField`) is a WorkspaceEdit: apply it, and return the asking tab's own part plus the rest.
   */
  async requestEdit(panelId: string, method: string, params: unknown, editField?: string): Promise<{ keep: TextEdit[]; rest: any }> {
    const panel = this.panels.get(panelId)
    if (!panel) throw new Error(t(M.notAttached))
    const result = await this.request(method, params)
    const edit = editField ? result?.[editField] : result
    let keep: TextEdit[] = []
    if (edit) {
      const applied = await this.applyWorkspaceEdit(edit, panel)
      if (!applied.applied) throw new Error(applied.failureReason ?? t(M.editNotApplied))
      keep = applied.keep
    }
    const rest = editField && result && typeof result === 'object' ? { ...result, [editField]: null } : null
    return { keep, rest }
  }

  /** Source of a library class (`jdt://contents/...`): attached sources, or Fernflower's decompilation. */
  async classFileContents(uri: string): Promise<string | null> {
    // The tab has the decoded form; the server needs its own spelling, remembered when it sent it.
    const text = await this.request('java/classFileContents', { uri: this.canonical.get(uriKey(uri)) ?? uri })
    return typeof text === 'string' ? text : null
  }

  /** A notification to JDT LS (no answer). */
  notifyServer(method: string, params: unknown): void {
    this.toServer({ jsonrpc: '2.0', method, params })
  }

  /** Development: run a JDT LS command (`orca plugin dev request . debugExecute`). */
  executeCommand(command: string, args: unknown[]): void {
    const id = this.nextId++
    this.pending.set(id, { panel: null, id: null, method: 'workspace/executeCommand' })
    this.toServer({ jsonrpc: '2.0', id, method: 'workspace/executeCommand', params: { command, arguments: args } })
  }

  /**
   * Stops the server and tells every tab to attach again (each reloads and lands on whatever hub
   * now serves its project). Resolves once the JDT LS process is gone, so its workspace folder
   * can be deleted.
   */
  async close(): Promise<void> {
    if (!this.closed) this.onDispose()
    this.closed = true
    const panels = [...this.panels.values()]
    this.panels.clear()
    for (const panel of panels) {
      if (panel.closeTimer) clearTimeout(panel.closeTimer)
      const waiter = panel.waiter
      panel.waiter = null
      waiter?.([])
    }
    this.dispose()
    if (this.exited) await this.exited
  }

  dispose(): void {
    if (!this.closed) this.onDispose()
    this.closed = true
    this.watcher?.close()
    if (this.problemsTimer) clearTimeout(this.problemsTimer)
    if (this.revalidateTimer) clearTimeout(this.revalidateTimer)
    if (this.fileTimer) clearTimeout(this.fileTimer)
    if (this.settingsTimer) clearTimeout(this.settingsTimer)
    if (this.dead || !this.proc) {
      this.dead = true
      this.flushReady()
      return
    }
    this.flushReady()
    const proc = this.proc
    const id = this.nextId++
    this.pending.set(id, { panel: null, id: null, method: 'shutdown' })
    proc.send({ jsonrpc: '2.0', id, method: 'shutdown', params: null })
    setTimeout(() => proc.send({ jsonrpc: '2.0', method: 'exit' }), 1000).unref?.()
    setTimeout(() => proc.kill(), 4000).unref?.()
  }
}

/**
 * What a server started for an agent says its client supports when no tab has opened yet: enough for
 * the agents' questions (Markdown hovers, nested outlines, diagnostics). The first tab to attach
 * brings the editor's real capabilities, which are kept for the next start.
 */
export const DEFAULT_CLIENT_CAPABILITIES = {
  textDocument: {
    synchronization: { didSave: true },
    hover: { contentFormat: ['markdown', 'plaintext'] },
    definition: { linkSupport: true },
    typeDefinition: { linkSupport: true },
    implementation: { linkSupport: true },
    references: {},
    documentSymbol: { hierarchicalDocumentSymbolSupport: true },
    publishDiagnostics: { relatedInformation: true, tagSupport: { valueSet: [1, 2] } },
    callHierarchy: {},
    typeHierarchy: {},
  },
  workspace: { symbol: {} },
}

/** Static registration only: dynamic registrations would reach whichever tab happened to ask. */
function withoutDynamicRegistration(value: any): any {
  if (Array.isArray(value)) return value.map(withoutDynamicRegistration)
  if (!value || typeof value !== 'object') return value
  const copy: any = {}
  for (const [key, item] of Object.entries(value)) copy[key] = key === 'dynamicRegistration' ? false : withoutDynamicRegistration(item)
  return copy
}
