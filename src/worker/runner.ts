// Run, debug and test for one project, the way vscode-java-debug and vscode-java-test drive the
// same JDT LS extensions: java-debug launches the program and speaks the Debug Adapter Protocol;
// the test plugin finds tests and builds the JUnit / TestNG launch, whose results come back over a
// socket this worker listens on. Several sessions can run at once (a server and its client); the tabs
// show the focused one, and starting the same program again replaces its earlier session.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BREAKPOINTS, RUN, RUN_OUTPUT } from '../protocol'
import { DapClient } from './dap'
import { readJdk } from './jdks'
import { JUnitResults, type TestNode, type TestSummary } from './junit'
import { messages, t } from '../i18n'

const M = messages({
  bundlesMissing: {
    en: 'Run and debug support is not loaded (see “Java: Show Runtime Info”; the download may have failed, or automatic download is off)',
    zh: '執行與偵錯元件還沒載入（看「Java: Show Runtime Info」；可能是下載失敗或自動下載已關閉）',
  },
  noMain: { en: 'No main method found in the project', zh: '專案裡找不到 main 方法' },
  chooseMain: { en: 'Choose the class to run', zh: '選擇要執行的類別' },
  buildErrors: { en: 'The project has compile errors', zh: '專案有編譯錯誤' },
  noTests: { en: 'No tests to run', zh: '沒有可以執行的測試' },
  testCount: { en: '{0} tests', zh: '{0} 個測試' },
  noTestLaunch: { en: 'Could not get the launch arguments for the tests', zh: '無法取得測試的啟動參數' },
  noTestNgRunner: { en: 'The TestNG runner is not available', zh: '沒有 TestNG 的執行器' },
  debuggerNotStarted: { en: 'The debugger did not start', zh: '偵錯工具沒有啟動' },
  cancelled: { en: 'Cancelled', zh: '已取消' },
  debugging: { en: 'Debugging {0}', zh: '偵錯 {0}' },
  running: { en: 'Running {0}', zh: '執行 {0}' },
  hotCodeReplace: { en: 'Hot code replace: {0}', zh: '程式碼熱替換：{0}' },
  coverageDone: { en: 'Coverage: {0}% of lines ({1} of {2}) in the main sources; shown beside the line numbers', zh: '涵蓋率：主要程式碼的 {0}% 行（{2} 行中 {1} 行），標在行號旁' },
  coverageFailed: { en: 'Could not read coverage: {0}', zh: '無法讀取涵蓋率：{0}' },
  coverageEmpty: { en: 'the run produced no coverage data', zh: '這次執行沒有產生涵蓋率資料' },
  coverageNoAgent: { en: 'Coverage needs the Test Runner for Java download (JaCoCo agent)', zh: '涵蓋率需要 Test Runner for Java 的下載（JaCoCo agent）' },
  repeatDone: { en: 'Ran {0} times:', zh: '跑了 {0} 次：' },
  repeatStopped: { en: 'Stopped after {0} of {1} runs:', zh: '跑了 {1} 次中的 {0} 次後停止：' },
  repeatFlaky: { en: 'flaky: {0} failed {1} of {2} times', zh: '時好時壞：{0} 在 {2} 次中失敗 {1} 次' },
  repeatBroken: { en: 'failed every time: {0}', zh: '每次都失敗：{0}' },
  repeatAllPassed: { en: 'all {0} tests passed every time', zh: '{0} 個測試每次都通過' },
  repeatSummaryFlaky: { en: '{0} flaky test(s) in {1} runs (details in the console)', zh: '{1} 次中有 {0} 個測試時好時壞（詳情在主控台）' },
  repeatSummaryBroken: { en: '{0} test(s) failed in all {1} runs', zh: '{0} 個測試在 {1} 次中全部失敗' },
  repeatSummaryPassed: { en: 'Every test passed in all {0} runs', zh: '{0} 次全部通過' },
  hcrApplied: { en: 'Applied code changes: {0}', zh: '已套用程式碼變更：{0}' },
  hcrNothing: { en: 'No changed classes to apply (save the file first; a build error also stops it)', zh: '沒有要套用的變更（先存檔；有編譯錯誤也不會套用）' },
  hcrFailed: { en: 'Could not apply code changes: {0}. Changes like adding a method or field need a restart.', zh: '無法套用程式碼變更：{0}。新增方法、欄位這類變更要重新啟動。' },
  hcrNotDebugging: { en: 'Code changes apply only to a program started with Debug', zh: '只有用「偵錯」啟動的程式才能套用程式碼變更' },
  ended: { en: 'Program ended', zh: '程式結束' },
  detached: { en: 'Disconnected from {0}', zh: '已中斷與 {0} 的連線' },
  attaching: { en: 'Attaching to {0}', zh: '連線到 {0}' },
  withArgs: { en: '  arguments: {0}', zh: '  程式參數：{0}' },
  withVmArgs: { en: '  VM options: {0}', zh: '  VM 參數：{0}' },
  withEnv: { en: '  environment: {0}', zh: '  環境變數：{0}' },
  withCwd: { en: '  working directory: {0}', zh: '  工作目錄：{0}' },
  endedWithCode: { en: 'Program ended (exit code {0})', zh: '程式結束（exit code {0}）' },
  nothingRunning: { en: 'No program is running', zh: '沒有執行中的程式' },
  cannot: { en: 'Cannot {0}', zh: '無法執行 {0}' },
})

/** `hitCondition`: stop on the Nth hit (java-debug takes a whole number). */
export type Breakpoint = { line: number; condition?: string; hitCondition?: string; logMessage?: string; verified?: boolean; message?: string }
export type Frame = { id: number; name: string; uri: string | null; line: number; column: number; file: string }
export type Stopped = { threadId: number; reason: string; text: string; frames: Frame[]; frameId: number | null }
export type SessionState = {
  id: number
  kind: 'run' | 'debug'
  test: boolean
  title: string
  state: 'starting' | 'running' | 'stopped' | 'ended'
  exitCode: number | null
  error: string | null
  stopped: Stopped | null
  threads: { id: number; name: string }[]
  /** Attached to a JVM that was already running: stopping detaches instead of ending it. */
  attached: boolean
}
export type SessionSummary = { id: number; title: string; kind: 'run' | 'debug'; test: boolean; state: SessionState['state']; attached: boolean; failed: boolean }
export type RunState = {
  /** The debugger and test runner bundles are loaded. */
  available: boolean
  /** The focused session: the one the panel shows and the controls act on. */
  session: SessionState | null
  /** Every session still kept (running ones and the last few that ended), oldest first. */
  sessions: SessionSummary[]
  tests: { title: string; summary: TestSummary; version: number } | null
  exceptionBreakpoints: string[]
  /** Something to say once in the status bar (hot code replace results); `id` grows with each new one. */
  notice: { id: number; text: string; error: boolean } | null
  /** The last coverage run: lines of the project's main sources covered by its tests. */
  coverage: { version: number; title: string; covered: number; total: number } | null
}
/** One file's lines (1-based) after a coverage run; `partial`: run, but some branch never taken. */
export type FileCoverage = { covered: number[]; partial: number[]; missed: number[] }
export type OutputChunk = { category: string; text: string }
/** A test class or method as vscode-java-test's server describes it. */
export type TestItem = {
  id: string
  label: string
  fullName: string
  jdtHandler: string
  projectName: string
  testKind: number
  testLevel: number
  uri?: string
  range?: unknown
  uniqueId?: string
  children?: TestItem[]
}
export type LaunchResult = { ok: true } | { ok: false; reason: string; buildErrors?: boolean; choices?: { mainClass: string; projectName: string; filePath?: string }[] }

export type RunnerHost = {
  root: string
  /** `workspace/executeCommand` on JDT LS. */
  exec: (command: string, args: unknown[], timeoutMs?: number) => Promise<any>
  /** Any other JDT LS request. */
  request: (method: string, params: unknown, timeoutMs?: number) => Promise<any>
  /** A URI as the tabs spell it / as the server does. */
  tabUri: (uri: string) => string
  serverUri: (uri: string) => string
  /** To every tab of the project. */
  publish: (method: string, params: unknown) => void
  /** Shows a location: in the tab that has the file, else in a new tab. */
  reveal: (uri: string, line: number) => void
  log: (line: string) => void
  /** Where breakpoints are remembered between sessions. */
  stateFile: string
  /** vscode-java-test's runner jar, for TestNG. */
  testRunnerJar: string | null
  /** JaCoCo's agent from vscode-java-test, for test coverage. */
  jacocoAgent: string | null
  /** The hotCodeReplace setting: apply saved changes to a debugged program on every build, on request, or never. */
  hotCodeReplace: () => Promise<HotCodeReplace>
}
export type HotCodeReplace = 'auto' | 'manual' | 'never'


const MAX_OUTPUT = 400_000
/** Test sources by their folder, as Maven and Gradle lay them out. */
const isTestSource = (relative: string) => /(^|[\\/])(test|tests|testFixtures|integrationTest|it)([\\/]|$)/i.test(relative)
/** The most rounds one repeated test run takes. */
export const REPEAT_MAX = 200
type Tally = { display: string; passed: number; failed: number; message: string | undefined }
/** Ended sessions kept for their output. */
const KEEP_ENDED = 3

/** A breakpoint's own fields, without what the adapter said about it. */
const own = (b: Breakpoint): Breakpoint => ({
  line: b.line,
  ...(b.condition ? { condition: String(b.condition) } : {}),
  ...(b.hitCondition && /^\s*\d+\s*$/.test(String(b.hitCondition)) ? { hitCondition: String(b.hitCondition).trim() } : {}),
  ...(b.logMessage ? { logMessage: String(b.logMessage) } : {}),
})

export type LaunchOptions = {
  debug: boolean
  /** The tab's file: its main class when none is named. */
  uri?: string
  mainClass?: string
  projectName?: string
  args?: string
  vmArgs?: string
  env?: Record<string, string>
  cwd?: string
  stopOnEntry?: boolean
  shortenCommandLine?: string
  encoding?: string
  /** A launch configuration's name, for the title. */
  name?: string
  /** Use the arguments remembered for the class (Run with arguments…). */
  remembered?: boolean
  force?: boolean
}
export type AttachOptions = { hostName: string; port: number; timeout?: number; projectName?: string; name?: string }
export type RunArgs = { args: string; vmArgs: string }
const TEST_KIND = { JUnit5: 0, JUnit4: 1, TestNG: 2, JUnit6: 3 }
const TEST_LEVEL_CLASS = 5

const key = (uri: string) => {
  let decoded = uri
  try {
    decoded = decodeURIComponent(uri)
  } catch {}
  return decoded.replace(/^file:\/+/i, 'file:///').toLowerCase()
}

/** One command line string from separate arguments, quoted as java-debug splits them again. */
export function joinArgs(args: unknown): string {
  if (typeof args === 'string') return args
  if (!Array.isArray(args)) return ''
  return args
    .map((arg) => {
      const text = String(arg)
      return text === '' || /[\s"]/.test(text) ? `"${text.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"` : text
    })
    .join(' ')
}

type Session = SessionState & {
  dap: DapClient | null
  server: net.Server | null
  relaunch: () => Promise<LaunchResult>
  ending: boolean
  /** What it runs (`main:demo.App`, `test`, `attach:host:port`): starting the same target again replaces it. */
  target: string
  output: OutputChunk[]
  outputSize: number
  results: JUnitResults | null
}
type StartConfig = { name: string; mainClass: string; projectName: string; modulePaths: string[]; classPaths: string[]; cwd: string; args: string; vmArgs: string; env?: Record<string, string>; stopOnEntry?: boolean; shortenCommandLine?: string; encoding?: string }

export class Runner {
  private readonly sessions: Session[] = []
  private focused: Session | null = null
  private nextSession = 1
  private readonly breakpoints = new Map<string, { uri: string; list: Breakpoint[] }>()
  private exceptionBreakpoints: string[] = []
  private readonly runArgs = new Map<string, RunArgs>()
  private outputPending: OutputChunk[] = []
  private outputTimer: ReturnType<typeof setTimeout> | null = null
  private publishTimer: ReturnType<typeof setTimeout> | null = null
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private results: JUnitResults | null = null
  private testsTitle = ''
  private testsVersion = 0
  /** The hotCodeReplace mode java-debug was last told, and the one in force. */
  private settingsSent: HotCodeReplace | null = null
  private hcr: HotCodeReplace = 'auto'
  private notice: RunState['notice'] = null
  private coverage: { version: number; title: string; covered: number; total: number; files: Map<string, FileCoverage> } | null = null
  available = false

  constructor(private readonly host: RunnerHost) {
    try {
      const saved = JSON.parse(readFileSync(host.stateFile, 'utf8')) as { breakpoints?: Record<string, Breakpoint[]>; exceptionBreakpoints?: string[]; runArgs?: Record<string, RunArgs> }
      for (const [uri, list] of Object.entries(saved.breakpoints ?? {})) {
        if (Array.isArray(list) && list.length) this.breakpoints.set(key(uri), { uri, list: list.map(own) })
      }
      this.exceptionBreakpoints = (saved.exceptionBreakpoints ?? []).filter((f) => f === 'caught' || f === 'uncaught')
      for (const [mainClass, value] of Object.entries(saved.runArgs ?? {})) {
        if (value && (value.args || value.vmArgs)) this.runArgs.set(mainClass, { args: String(value.args ?? ''), vmArgs: String(value.vmArgs ?? '') })
      }
    } catch {}
  }

  // ---- what the tabs see ----------------------------------------------------------------------

  state(): RunState {
    const s = this.focused
    return {
      available: this.available,
      session: s && { id: s.id, kind: s.kind, test: s.test, title: s.title, state: s.state, exitCode: s.exitCode, error: s.error, stopped: s.stopped, threads: s.threads, attached: s.attached },
      sessions: this.sessions.map((x) => ({ id: x.id, title: x.title, kind: x.kind, test: x.test, state: x.state, attached: x.attached, failed: x.error !== null })),
      tests: this.results && { title: this.testsTitle, summary: this.results.summary(), version: this.testsVersion },
      exceptionBreakpoints: this.exceptionBreakpoints,
      notice: this.notice,
      coverage: this.coverage && { version: this.coverage.version, title: this.coverage.title, covered: this.coverage.covered, total: this.coverage.total },
    }
  }

  /** A file's lines from the last coverage run (null: not in it). */
  coverageOf(uri: string): FileCoverage | null {
    return this.coverage?.files.get(key(uri)) ?? null
  }

  clearCoverage(): void {
    if (!this.coverage) return
    this.coverage = null
    this.publish()
  }

  /** Reads JaCoCo's results through vscode-java-test's server (it maps classes back to sources). */
  private async readCoverage(session: Session, projectName: string, dir: string, title: string): Promise<void> {
    try {
      const files = ((await this.host.exec('vscode.java.test.jacoco.getCoverageDetail', [projectName, dir], 120_000)) ?? []) as { uriString: string; lineCoverages?: { lineNumber: number; hit: number; branchCoverages?: { hit: number }[] }[] }[]
      const map = new Map<string, FileCoverage>()
      let covered = 0
      let total = 0
      for (const f of files) {
        const file: FileCoverage = { covered: [], partial: [], missed: [] }
        for (const line of f.lineCoverages ?? []) {
          if (line.hit <= 0) file.missed.push(line.lineNumber)
          else if ((line.branchCoverages ?? []).some((b) => b.hit <= 0)) file.partial.push(line.lineNumber)
          else file.covered.push(line.lineNumber)
        }
        const uri = this.host.tabUri(f.uriString)
        map.set(key(uri), file)
        // The figure is about the code under test: test sources do not count.
        let filePath = ''
        try {
          filePath = fileURLToPath(f.uriString)
        } catch {}
        if (!isTestSource(path.relative(this.host.root, filePath))) {
          covered += file.covered.length + file.partial.length
          total += file.covered.length + file.partial.length + file.missed.length
        }
      }
      if (!map.size) throw new Error(t(M.coverageEmpty))
      this.coverage = { version: (this.coverage?.version ?? 0) + 1, title, covered, total, files: map }
      const percent = total ? Math.round((100 * covered) / total) : 0
      this.print(session, `\n${t(M.coverageDone, percent, covered, total)}\n`, 'console')
      this.tell(t(M.coverageDone, percent, covered, total))
    } catch (error) {
      this.print(session, `\n${t(M.coverageFailed, (error as Error).message)}\n`, 'stderr')
      this.tell(t(M.coverageFailed, (error as Error).message), true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  private tell(text: string, error = false): void {
    this.notice = { id: (this.notice?.id ?? 0) + 1, text, error }
    this.publish()
  }

  /** Everything a tab needs when it attaches. */
  snapshot(uri: string): { state: RunState; breakpoints: Breakpoint[]; output: OutputChunk[] } {
    return { state: this.state(), breakpoints: this.breakpoints.get(key(uri))?.list ?? [], output: this.focused?.output ?? [] }
  }

  testResults(): TestNode[] {
    return this.results?.list() ?? []
  }

  private publish(): void {
    this.publishTimer ??= setTimeout(() => {
      this.publishTimer = null
      this.host.publish(RUN, this.state())
    }, 40)
  }

  /** Adds to a session's output; the tabs get it while that session is the focused one. */
  private print(session: Session, text: string, category = 'console'): void {
    if (!text) return
    const chunk = { category, text }
    session.output.push(chunk)
    session.outputSize += text.length
    while (session.outputSize > MAX_OUTPUT && session.output.length > 1) session.outputSize -= session.output.shift()!.text.length
    if (session !== this.focused) return
    this.outputPending.push(chunk)
    this.outputTimer ??= setTimeout(() => {
      this.outputTimer = null
      this.host.publish(RUN_OUTPUT, { chunks: this.outputPending.splice(0) })
    }, 50)
  }

  // ---- breakpoints ----------------------------------------------------------------------------

  async setBreakpoints(uri: string, list: Breakpoint[]): Promise<Breakpoint[]> {
    const clean = [...new Map(list.filter((b) => Number.isInteger(b.line) && b.line > 0).map((b) => [b.line, own(b)])).values()].sort((a, b) => a.line - b.line)
    const k = key(uri)
    if (clean.length) this.breakpoints.set(k, { uri: this.host.serverUri(uri), list: clean })
    else this.breakpoints.delete(k)
    this.save()
    for (const session of this.debugging()) await this.sendBreakpoints(session, k)
    const current = this.breakpoints.get(k)?.list ?? []
    this.host.publish(BREAKPOINTS, { uri: this.host.tabUri(uri), breakpoints: current })
    return current
  }

  async setExceptionBreakpoints(filters: string[]): Promise<void> {
    this.exceptionBreakpoints = filters.filter((f) => f === 'caught' || f === 'uncaught')
    this.save()
    for (const s of this.debugging()) await s.dap!.request('setExceptionBreakpoints', { filters: this.exceptionBreakpoints }).catch(() => {})
    this.publish()
  }

  /** Debug sessions still connected. */
  private debugging(): Session[] {
    return this.sessions.filter((s) => s.dap && s.kind === 'debug' && s.state !== 'ended')
  }

  /** Shows another session in the panel. */
  focus(id: number): void {
    const session = this.sessions.find((s) => s.id === id)
    if (session) this.setFocus(session)
  }

  private setFocus(session: Session): void {
    if (this.focused === session) return
    this.focused = session
    // The console shows the focused session's output from its start.
    this.outputPending = []
    this.host.publish(RUN_OUTPUT, { reset: true, chunks: session.output })
    this.publish()
  }

  private save(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      try {
        mkdirSync(path.dirname(this.host.stateFile), { recursive: true })
        const breakpoints = Object.fromEntries([...this.breakpoints.values()].map((b) => [b.uri, b.list.map(own)]))
        writeFileSync(this.host.stateFile, JSON.stringify({ breakpoints, exceptionBreakpoints: this.exceptionBreakpoints, runArgs: Object.fromEntries(this.runArgs) }))
      } catch (error) {
        this.host.log(`[run] cannot save breakpoints: ${(error as Error).message}`)
      }
    }, 500)
  }

  /** Sends one file's breakpoints (or every file's) to the adapter and records what it verified. */
  private async sendBreakpoints(session: Session, only?: string): Promise<void> {
    const dap = session.dap
    if (!dap) return
    const targets = only ? [[only, this.breakpoints.get(only) ?? { uri: only, list: [] }] as const] : [...this.breakpoints]
    for (const [k, entry] of targets) {
      let file: string
      try {
        file = fileURLToPath(entry.uri)
      } catch {
        continue
      }
      try {
        const body = await dap.request('setBreakpoints', {
          source: { name: path.basename(file), path: file },
          breakpoints: entry.list.map(own),
          sourceModified: false,
        })
        const answers: { verified?: boolean; message?: string }[] = body.breakpoints ?? []
        entry.list.forEach((b, i) => {
          b.verified = answers[i]?.verified !== false
          b.message = answers[i]?.message
        })
        if (this.breakpoints.has(k)) this.host.publish(BREAKPOINTS, { uri: this.host.tabUri(entry.uri), breakpoints: entry.list })
      } catch (error) {
        this.host.log(`[run] setBreakpoints ${file}: ${(error as Error).message}`)
      }
    }
  }

  // ---- launching ------------------------------------------------------------------------------

  private requireBundles(): void {
    if (!this.available) throw new Error(t(M.bundlesMissing))
  }

  /** Main classes in `uri` (a file), or in the whole project when it has none. */
  async mainClasses(uri?: string): Promise<{ mainClass: string; projectName: string; filePath?: string; range?: unknown }[]> {
    this.requireBundles()
    if (uri) {
      const inFile = ((await this.host.exec('vscode.java.resolveMainMethod', [this.host.serverUri(uri)]).catch(() => [])) ?? []) as { mainClass: string; projectName: string; range?: unknown }[]
      if (inFile.length) return inFile.map((m) => ({ mainClass: m.mainClass, projectName: m.projectName, range: m.range }))
    }
    return ((await this.host.exec('vscode.java.resolveMainClass', [])) ?? []) as { mainClass: string; projectName: string; filePath?: string }[]
  }

  /** Compiles what changed; false when the project has errors (the caller may launch anyway). */
  private async build(): Promise<boolean> {
    // BuildWorkspaceStatus: 0 failed, 1 succeeded, 2 with errors, 3 cancelled.
    const status = await this.host.request('java/buildWorkspace', false, 300_000).catch((error) => {
      this.host.log(`[run] build: ${(error as Error).message}`)
      return 1
    })
    return status === 1
  }

  /** The arguments remembered for a main class ("Run with arguments…"). */
  runArgsOf(mainClass: string): RunArgs {
    return this.runArgs.get(mainClass) ?? { args: '', vmArgs: '' }
  }

  setRunArgs(mainClass: string, value: RunArgs): void {
    const clean = { args: String(value.args ?? '').trim(), vmArgs: String(value.vmArgs ?? '').trim() }
    if (clean.args || clean.vmArgs) this.runArgs.set(mainClass, clean)
    else this.runArgs.delete(mainClass)
    this.save()
  }

  async launchMain(options: LaunchOptions): Promise<LaunchResult> {
    this.requireBundles()
    let uri = options.uri
    let named = options.mainClass
    // A launch configuration's "${file}": the class of that file.
    if (named?.startsWith('file:') && !named.startsWith('file://')) {
      uri = pathToFileURL(named.slice(5)).href
      named = undefined
    }
    let target = named ? { mainClass: named, projectName: options.projectName ?? '' } : null
    if (!target) {
      const found = (await this.mainClasses(uri)).filter((m) => !options.projectName || m.projectName === options.projectName)
      if (!found.length) return { ok: false, reason: t(M.noMain) }
      if (found.length > 1) return { ok: false, reason: t(M.chooseMain), choices: found }
      target = found[0]
    }
    if (!options.force && !(await this.build())) return { ok: false, reason: t(M.buildErrors), buildErrors: true }
    const { mainClass, projectName } = target
    const remembered = options.remembered ? this.runArgs.get(mainClass) : undefined
    const args = options.args ?? remembered?.args ?? ''
    const vmArgs = options.vmArgs ?? remembered?.vmArgs ?? ''
    const launch = async (): Promise<LaunchResult> => {
      const session = await this.begin(options.debug ? 'debug' : 'run', false, options.name ?? mainClass.split('.').pop()!, launch, `main:${options.name ?? mainClass}`)
      try {
        const [modulePaths, classPaths] = ((await this.host.exec('vscode.java.resolveClasspath', [mainClass, projectName])) ?? [[], []]) as [string[], string[]]
        await this.start(session, {
          name: options.name ?? mainClass,
          mainClass,
          projectName,
          modulePaths,
          classPaths,
          cwd: options.cwd ?? this.host.root,
          args,
          vmArgs,
          env: options.env,
          stopOnEntry: options.stopOnEntry,
          shortenCommandLine: options.shortenCommandLine,
          encoding: options.encoding,
        })
        return { ok: true }
      } catch (error) {
        return this.failed(session, error)
      }
    }
    return launch()
  }

  /** Attaches the debugger to a JVM started with -agentlib:jdwp=transport=dt_socket,server=y,address=<port>. */
  async attach(options: AttachOptions): Promise<LaunchResult> {
    this.requireBundles()
    const where = `${options.hostName}:${options.port}`
    const timeout = options.timeout ?? 30_000
    const launch = async (): Promise<LaunchResult> => {
      const session = await this.begin('debug', false, options.name ?? where, launch, `attach:${where}`)
      session.attached = true
      try {
        const dap = await this.connect(session)
        this.print(session, `${t(M.attaching, where)}\n`, 'console')
        await dap.request('attach', { type: 'java', request: 'attach', name: options.name ?? where, hostName: options.hostName, port: options.port, timeout, ...(options.projectName ? { projectName: options.projectName } : {}) }, timeout + 15_000)
        if (session.state === 'starting') session.state = 'running'
        this.publish()
        return { ok: true }
      } catch (error) {
        return this.failed(session, error)
      }
    }
    return launch()
  }

  /** Test classes and methods declared in a file. */
  async testsIn(uri: string): Promise<TestItem[]> {
    if (!this.available) return []
    return ((await this.host.exec('vscode.java.test.findTestTypesAndMethods', [this.host.serverUri(uri)])) ?? []) as TestItem[]
  }

  /** The project's test roots, for "run every test". */
  async testProjects(): Promise<TestItem[]> {
    if (!this.available) return []
    return ((await this.host.exec('vscode.java.test.findJavaProjects', [pathToFileURL(this.host.root).href])) ?? []) as TestItem[]
  }

  /** The test classes of a project or package item; a class or method item is itself. */
  private async testClassesOf(item: TestItem): Promise<TestItem[]> {
    if (item.testLevel >= TEST_LEVEL_CLASS) return [item]
    const found = ((await this.host.exec('vscode.java.test.findTestPackagesAndTypes', [item.jdtHandler]).catch(() => [])) ?? []) as TestItem[]
    const classes = (nodes: TestItem[]): TestItem[] => nodes.flatMap((node) => (node.testLevel === TEST_LEVEL_CLASS ? [node] : classes(node.children ?? [])))
    return classes(found)
  }

  /** Where a stack trace line (`at demo.App.main(App.java:10)`) points, as a tab URI and line. */
  async locate(traceLine: string): Promise<{ uri: string; line: number } | null> {
    const m = /\(([\w$]+\.java):(\d+)\)/.exec(traceLine)
    if (!m) return null
    const found = (await this.host.exec('java.project.resolveStackTraceLocation', [traceLine.trim().replace(/^at\s+/, '')]).catch(() => null)) as string | null
    if (!found) return null
    return { uri: this.host.tabUri(found.replace(/#L?\d+$/, '')), line: Number(m[2]) }
  }

  /**
   * `repeat`: run the same tests that many times in a row (a flaky test), then say which ones failed
   * in some runs and passed in others. Stopping the session stops the rounds.
   */
  async runTests(options: { debug: boolean; items: TestItem[]; force?: boolean; repeat?: number; coverage?: boolean }): Promise<LaunchResult> {
    this.requireBundles()
    const asked = options.items.filter((i) => i && typeof i.fullName === 'string')
    // A project or a package is run as the test classes inside it.
    const items = (await Promise.all(asked.map((item) => this.testClassesOf(item)))).flat()
    if (!items.length) return { ok: false, reason: t(M.noTests) }
    if (!options.force && !(await this.build())) return { ok: false, reason: t(M.buildErrors), buildErrors: true }
    const first = items[0]
    const baseTitle = asked.length === 1 ? asked[0].label.replace(/\(.*$/, '') : t(M.testCount, items.length)
    const coverage = options.coverage === true && !options.debug
    if (coverage && !this.host.jacocoAgent) return { ok: false, reason: t(M.coverageNoAgent) }
    const rounds = coverage ? 1 : Math.max(1, Math.min(REPEAT_MAX, Math.floor(Number(options.repeat) || 1)))
    const tally = new Map<string, Tally>()
    let round = 0
    let latest: Session | null = null
    const launch = async (): Promise<LaunchResult> => {
      round = Math.min(round + 1, rounds)
      const title = rounds > 1 ? `${baseTitle} (${round}/${rounds})` : baseTitle
      // Restart from the panel begins the rounds again.
      const restart = () => {
        round = 0
        tally.clear()
        return launch()
      }
      const session = await this.begin(options.debug ? 'debug' : 'run', true, title, restart, 'test')
      latest = session
      try {
        const results = new JUnitResults()
        this.results = results
        session.results = results
        this.testsTitle = title
        if (rounds > 1) {
          results.onEnd = () => {
            // A restart began the rounds again: this one no longer counts.
            if (latest !== session) return
            for (const node of results.list()) {
              if (node.suite) continue
              const entry = tally.get(node.name) ?? { display: node.display || node.name, passed: 0, failed: 0, message: undefined }
              if (node.state === 'passed') entry.passed++
              else if (node.state === 'failed' || node.state === 'errored') {
                entry.failed++
                entry.message ??= node.message
              }
              tally.set(node.name, entry)
            }
            // Stopped by hand, or the last round: report. Otherwise the next round, without building again.
            if (session.ending || round >= rounds) this.reportRounds(session, round, rounds, tally)
            else void launch()
          }
        }
        results.onChange = () => {
          this.testsVersion++
          this.publish()
        }
        // JaCoCo writes its data when the test JVM exits; read it once the results are in.
        const coverageDir = coverage ? mkdtempSync(path.join(os.tmpdir(), 'orca-java-coverage-')) : null
        if (coverageDir) results.onEnd = () => void this.readCoverage(session, first.projectName, coverageDir, baseTitle)
        const server = net.createServer()
        session.server = server
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject)
          server.listen(0, '127.0.0.1', resolve)
        })
        const port = (server.address() as net.AddressInfo).port
        const testng = first.testKind === TEST_KIND.TestNG
        server.on('connection', (socket) => {
          socket.setEncoding('utf8')
          socket.on('data', (data: string) => (testng ? this.feedTestNg(results, data) : results.feed(data)))
          socket.on('error', () => {})
        })
        const classLevel = first.testLevel === TEST_LEVEL_CLASS
        const answer = await this.host.exec('vscode.java.test.junit.argument', [
          JSON.stringify({
            projectName: first.projectName,
            testLevel: first.testLevel,
            testKind: first.testKind,
            testNames: testng || classLevel ? items.map((i) => i.fullName) : items.map((i) => i.jdtHandler),
            testHandles: classLevel && items.length > 1 ? items.map((i) => i.jdtHandler) : [],
            executionClassNames: items.map(() => null),
            uniqueId: items.length === 1 ? first.uniqueId : undefined,
          }),
        ])
        const body = answer?.body as { workingDirectory: string; mainClass: string; projectName: string; classpath: string[]; modulepath: string[]; vmArguments: string[]; programArguments: string[] } | undefined
        if (!body || answer?.errorMessage) throw new Error(answer?.errorMessage || t(M.noTestLaunch))
        let mainClass = body.mainClass
        let args = [...(body.programArguments ?? [])]
        const classPaths = [...(body.classpath ?? [])]
        if (testng) {
          if (!this.host.testRunnerJar) throw new Error(t(M.noTestNgRunner))
          mainClass = 'com.microsoft.java.test.runner.Launcher'
          classPaths.push(this.host.testRunnerJar)
          args = [String(port), 'testng', ...items.map((i) => i.fullName)]
        } else {
          // The port the server put there is a placeholder: the runner connects back to ours.
          const at = args.lastIndexOf('-port')
          if (at >= 0 && at + 1 < args.length) args[at + 1] = String(port)
          else args.push('-port', String(port))
        }
        await this.start(session, {
          name: `Test ${title}`,
          mainClass,
          projectName: body.projectName || first.projectName,
          modulePaths: body.modulepath ?? [],
          classPaths,
          cwd: body.workingDirectory || this.host.root,
          args: joinArgs(args),
          vmArgs: joinArgs([...(body.vmArguments ?? []), ...(coverageDir ? [`-javaagent:${this.host.jacocoAgent}=destfile=${path.join(coverageDir, 'jacoco.exec')}`] : [])]),
        })
        return { ok: true }
      } catch (error) {
        return this.failed(session, error)
      }
    }
    return launch()
  }

  private reportRounds(session: Session, done: number, rounds: number, tally: Map<string, Tally>): void {
    const flaky = [...tally.values()].filter((e) => e.passed > 0 && e.failed > 0)
    const broken = [...tally.values()].filter((e) => e.passed === 0 && e.failed > 0)
    const lines = [t(done < rounds ? M.repeatStopped : M.repeatDone, done, rounds)]
    const why = (e: Tally) => (e.message ? ` — ${e.message.split(/\r?\n/)[0].slice(0, 200)}` : '')
    for (const e of flaky) lines.push(`  ${t(M.repeatFlaky, e.display, e.failed, e.passed + e.failed)}${why(e)}`)
    for (const e of broken) lines.push(`  ${t(M.repeatBroken, e.display)}${why(e)}`)
    if (!flaky.length && !broken.length) lines.push(`  ${t(M.repeatAllPassed, tally.size)}`)
    this.print(session, `\n${lines.join('\n')}\n`, flaky.length || broken.length ? 'stderr' : 'console')
    const summary = flaky.length ? t(M.repeatSummaryFlaky, flaky.length, done) : broken.length ? t(M.repeatSummaryBroken, broken.length, done) : t(M.repeatSummaryPassed, done)
    this.tell(summary, flaky.length > 0 || broken.length > 0)
  }

  /** vscode-java-test's own runner (TestNG): `@@<TestRunner-{json}-TestRunner>` messages. */
  private testNgBuffer = ''
  private feedTestNg(results: JUnitResults, data: string): void {
    this.testNgBuffer += data
    const pattern = /@@<TestRunner-(\{[\s\S]*?\})-TestRunner>/g
    let match: RegExpExecArray | null
    let consumed = 0
    while ((match = pattern.exec(this.testNgBuffer))) {
      consumed = pattern.lastIndex
      try {
        const message = JSON.parse(match[1]) as { name: string; attributes?: { name?: string; message?: string; trace?: string; duration?: string } }
        const full = message.attributes?.name ?? ''
        const [className, method = ''] = full.split('#')
        const name = `${method}(${className})`
        if (message.name === 'testStarted') results.feed(`%TESTS  ${full},${name}\n`)
        else if (message.name === 'testFailed') results.feed(`%FAILED ${full},${name}\n%TRACES \n${message.attributes?.trace ?? message.attributes?.message ?? ''}\n%TRACEE \n%TESTE  ${full},${name}\n`)
        else if (message.name === 'testSkipped') results.feed(`%TESTS  ${full},@Ignore: ${name}\n%TESTE  ${full},@Ignore: ${name}\n`)
        else if (message.name === 'testFinished') results.feed(`%TESTE  ${full},${name}\n`)
      } catch {}
    }
    this.testNgBuffer = this.testNgBuffer.slice(consumed)
  }

  private async begin(kind: 'run' | 'debug', test: boolean, title: string, relaunch: () => Promise<LaunchResult>, target: string): Promise<Session> {
    // The same program again replaces its earlier session; other programs keep running.
    for (const old of this.sessions.filter((s) => s.target === target && s.state !== 'ended')) await this.end(old)
    const session: Session = { id: this.nextSession++, kind, test, title, state: 'starting', exitCode: null, error: null, stopped: null, threads: [], attached: false, dap: null, server: null, relaunch, ending: false, target, output: [], outputSize: 0, results: null }
    this.sessions.push(session)
    // Forget the oldest ended sessions.
    const ended = this.sessions.filter((s) => s.state === 'ended')
    for (const old of ended.slice(0, Math.max(0, ended.length - KEEP_ENDED))) this.sessions.splice(this.sessions.indexOf(old), 1)
    this.setFocus(session)
    this.publish()
    return session
  }

  private failed(session: Session, error: unknown): LaunchResult {
    const reason = String((error as Error)?.message ?? error)
    this.host.log(`[run] ${session.title}: ${reason}`)
    session.error = reason
    this.print(session, `${reason}\n`, 'stderr')
    this.finish(session)
    return { ok: false, reason }
  }

  /** A fresh debug adapter for the session, initialized. */
  private async connect(session: Session): Promise<DapClient> {
    this.hcr = await this.host.hotCodeReplace().catch((): HotCodeReplace => 'auto')
    if (this.settingsSent !== this.hcr) {
      this.settingsSent = this.hcr
      await this.host
        .exec('vscode.java.updateDebugSettings', [
          JSON.stringify({ showHex: false, showStaticVariables: false, showQualifiedNames: false, showLogicalStructure: true, showToString: true, maxStringLength: 0, numericPrecision: 0, hotCodeReplace: this.hcr, logLevel: 'WARNING', exceptionFilters: { skipClasses: [], allowClasses: [] }, jdwpRequestTimeout: 3000 }),
        ])
        .catch(() => {})
    }
    const port = Number(await this.host.exec('vscode.java.startDebugSession', []))
    if (!Number.isFinite(port) || port <= 0) throw new Error(t(M.debuggerNotStarted))
    if (session.ending || session.state === 'ended') throw new Error(t(M.cancelled))
    const dap = new DapClient(port, this.host.log)
    session.dap = dap
    dap.onEvent = (event, body) => void this.onEvent(session, event, body)
    dap.onClose = () => this.finish(session)
    await dap.connect()
    await dap.request('initialize', { clientID: 'orca', clientName: 'Orca', adapterID: 'java', pathFormat: 'path', linesStartAt1: true, columnsStartAt1: true, supportsVariableType: true, supportsRunInTerminalRequest: false, locale: 'en' })
    return dap
  }

  /** Connects to a fresh debug adapter and launches `config` on it. */
  private async start(session: Session, config: StartConfig): Promise<void> {
    let javaExec: string | undefined
    try {
      javaExec = (await this.host.exec('vscode.java.resolveJavaExecutable', [config.mainClass, config.projectName])) || undefined
    } catch {}
    // Long classpaths do not fit a Windows command line: pass them in an @argfile (Java 9+) or a jar manifest.
    const length = config.classPaths.join(path.delimiter).length + config.modulePaths.join(path.delimiter).length + config.args.length + config.vmArgs.length
    const limit = process.platform === 'win32' ? 30_000 : 200_000
    let shortenCommandLine = config.shortenCommandLine && config.shortenCommandLine !== 'auto' ? config.shortenCommandLine : 'none'
    if ((!config.shortenCommandLine || config.shortenCommandLine === 'auto') && length > limit) {
      const major = javaExec ? readJdk(path.dirname(path.dirname(javaExec)))?.major : undefined
      shortenCommandLine = major !== undefined && major < 9 ? 'jarmanifest' : 'argfile'
    }
    const dap = await this.connect(session)
    const title = t(session.kind === 'debug' ? M.debugging : M.running, config.name)
    // Say what this run uses: remembered or configured arguments should never be a surprise.
    const env = Object.keys(config.env ?? {})
    this.print(
      session,
      [
        title,
        ...(config.args ? [t(M.withArgs, config.args)] : []),
        ...(config.vmArgs ? [t(M.withVmArgs, config.vmArgs)] : []),
        // Names only: values are often secrets.
        ...(env.length ? [t(M.withEnv, env.join(', '))] : []),
        ...(path.resolve(config.cwd) !== path.resolve(this.host.root) ? [t(M.withCwd, config.cwd)] : []),
      ].join('\n') + '\n',
      'console',
    )
    await dap.request(
      'launch',
      {
        type: 'java',
        request: 'launch',
        name: config.name,
        mainClass: config.mainClass,
        projectName: config.projectName,
        modulePaths: config.modulePaths,
        classPaths: config.classPaths,
        cwd: config.cwd,
        args: config.args,
        vmArgs: config.vmArgs,
        ...(config.env && env.length ? { env: config.env } : {}),
        ...(javaExec ? { javaExec } : {}),
        encoding: config.encoding ?? 'UTF-8',
        console: 'internalConsole',
        shortenCommandLine,
        noDebug: session.kind !== 'debug',
        stopOnEntry: config.stopOnEntry === true && session.kind === 'debug',
      },
      180_000,
    )
    if (session.state === 'starting') session.state = 'running'
    this.publish()
  }

  private async onEvent(session: Session, event: string, body: any): Promise<void> {
    if (event === 'exited') {
      // May come after 'terminated'.
      session.exitCode = typeof body.exitCode === 'number' ? body.exitCode : null
      return this.publish()
    }
    const dap = session.dap
    if (!dap || session.state === 'ended') return
    switch (event) {
      case 'initialized':
        if (session.kind === 'debug') {
          await this.sendBreakpoints(session)
          await dap.request('setExceptionBreakpoints', { filters: this.exceptionBreakpoints }).catch(() => {})
        }
        await dap.request('configurationDone').catch((error) => this.host.log(`[run] configurationDone: ${(error as Error).message}`))
        return
      case 'output':
        if (body.category !== 'telemetry' && typeof body.output === 'string') this.print(session, body.output, body.category ?? 'console')
        return
      case 'stopped':
        return this.onStopped(session, body)
      case 'continued':
        session.state = 'running'
        session.stopped = null
        return this.publish()
      case 'terminated':
        void dap.request('disconnect', { restart: false }, 3000).catch(() => {})
        // The exit code arrives in its own event, usually right after.
        setTimeout(() => this.finish(session), 150)
        return
      case 'usernotification':
        if (body.message) this.print(session, `${body.message}\n`, body.notificationType === 'ERROR' ? 'stderr' : 'console')
        return
      case 'hotcodereplace': {
        // java-debug says when a build finished; applying the new classes is the client's request
        // (vscode-java-debug does the same in its "auto" mode).
        const change = String(body.changeType ?? '').toUpperCase()
        if (change === 'BUILD_COMPLETE' || change === '5') {
          if (this.hcr === 'auto' && session.kind === 'debug') await this.redefine(session, false)
          return
        }
        if ((change === 'ERROR' || change === '1' || change === 'WARNING' || change === '2') && body.message) {
          const error = change === 'ERROR' || change === '1'
          this.print(session, `${t(M.hotCodeReplace, body.message)}\n`, error ? 'stderr' : 'console')
          this.tell(t(error ? M.hcrFailed : M.hotCodeReplace, body.message), error)
        }
        return
      }
      default:
        return
    }
  }

  private frameOf(frame: any): Frame {
    const source: string = frame.source?.path ?? ''
    let uri: string | null = null
    if (/^jdt:/.test(source)) uri = this.host.tabUri(source)
    else if (source && path.isAbsolute(source) && existsSync(source)) uri = this.host.tabUri(pathToFileURL(source).href)
    return { id: frame.id, name: String(frame.name ?? ''), uri, line: Number(frame.line ?? 0), column: Number(frame.column ?? 1), file: frame.source?.name ?? '' }
  }

  private async frames(session: Session, threadId: number): Promise<Frame[]> {
    const body = await session.dap!.request('stackTrace', { threadId, startFrame: 0, levels: 60 })
    return ((body.stackFrames ?? []) as any[]).map((f) => this.frameOf(f))
  }

  private async onStopped(session: Session, body: any): Promise<void> {
    const dap = session.dap!
    try {
      session.threads = (((await dap.request('threads')).threads ?? []) as { id: number; name: string }[]).map((t) => ({ id: t.id, name: t.name }))
      const threadId: number = typeof body.threadId === 'number' ? body.threadId : session.threads[0]?.id
      const frames = await this.frames(session, threadId)
      let text = String(body.description ?? body.text ?? '')
      if (body.reason === 'exception') {
        const info = await dap.request('exceptionInfo', { threadId }).catch(() => null)
        if (info) text = [info.exceptionId, info.description].filter(Boolean).join(': ')
      }
      if (session.state === 'ended') return
      session.state = 'stopped'
      session.stopped = { threadId, reason: String(body.reason ?? ''), text, frames, frameId: frames[0]?.id ?? null }
      // Where the program stopped is what the user needs to see now.
      this.setFocus(session)
      this.publish()
      const top = frames.find((f) => f.uri?.startsWith('file:'))
      if (top?.uri && top === frames[0]) this.host.reveal(top.uri, top.line)
    } catch (error) {
      this.host.log(`[run] stopped: ${(error as Error).message}`)
    }
  }

  private finish(session: Session): void {
    if (session.state === 'ended') return
    session.state = 'ended'
    session.stopped = null
    session.threads = []
    const dap = session.dap
    session.dap = null
    dap?.close()
    // The runner's last lines may still be in flight on its own socket.
    const server = session.server
    session.server = null
    setTimeout(() => {
      server?.close()
      if (session.test) session.results?.end()
    }, 300)
    if (session.error === null) this.print(session, `\n${session.attached ? t(M.detached, session.title) : session.exitCode !== null ? t(M.endedWithCode, session.exitCode) : t(M.ended)}\n`, 'console')
    if (!this.debugging().length) for (const entry of this.breakpoints.values()) for (const b of entry.list) delete b.verified
    this.publish()
  }

  // ---- while it runs --------------------------------------------------------------------------

  private live(): { session: Session; dap: DapClient } {
    const session = this.focused
    if (!session?.dap || session.state === 'ended') throw new Error(t(M.nothingRunning))
    return { session, dap: session.dap }
  }

  /**
   * Saved sources while something is being debugged: JDT LS compiles a file open in a tab only on an
   * explicit build, and hot code replace needs the new class files (java-debug then reports the
   * build, and "auto" applies it).
   */
  sourcesChanged(): void {
    if (!this.sessions.some((s) => s.kind === 'debug' && s.state !== 'ended')) return
    if (this.sourcesTimer) clearTimeout(this.sourcesTimer)
    // Let JDT LS take in the file change first (it refreshes the resource when its build is idle).
    this.sourcesTimer = setTimeout(() => {
      this.sourcesTimer = null
      if (this.hcr === 'never') return
      void this.build()
    }, 700)
  }
  private sourcesTimer: ReturnType<typeof setTimeout> | null = null

  /** Loads the classes changed since the last build into the debugged JVM. */
  private async redefine(session: Session, asked: boolean): Promise<void> {
    if (!session.dap || session.kind !== 'debug' || session.state === 'ended') {
      if (asked) throw new Error(t(M.hcrNotDebugging))
      return
    }
    let changed: string[]
    try {
      const body = await session.dap.request('redefineClasses', {}, 30_000)
      changed = ((body?.changedClasses ?? []) as unknown[]).map(String)
    } catch (error) {
      const message = (error as Error).message
      this.print(session, `${t(M.hcrFailed, message)}\n`, 'stderr')
      return this.tell(t(M.hcrFailed, message), true)
    }
    if (!changed.length) {
      if (asked) this.tell(t(M.hcrNothing))
      return
    }
    const names = changed.map((c) => c.split('.').pop()).join(', ')
    this.host.log(`[run] hot code replace: ${changed.join(', ')}`)
    this.print(session, `${t(M.hcrApplied, names)}\n`, 'console')
    this.tell(t(M.hcrApplied, names))
  }

  async control(action: string): Promise<void> {
    if (action === 'stop') return this.stop()
    if (action === 'hotReplace') return this.redefine(this.live().session, true)
    if (action === 'clearCoverage') return this.clearCoverage()
    if (action === 'stopAll') {
      await Promise.all(this.sessions.map((s) => this.end(s)))
      return
    }
    if (action === 'restart') {
      const relaunch = this.focused?.relaunch
      if (relaunch) await relaunch()
      return
    }
    const { session, dap } = this.live()
    const threadId = session.stopped?.threadId ?? session.threads[0]?.id
    if (action === 'pause') {
      const threads = (((await dap.request('threads')).threads ?? []) as { id: number }[]).map((t) => t.id)
      await dap.request('pause', { threadId: threadId ?? threads[0] })
      return
    }
    const command = { continue: 'continue', next: 'next', stepIn: 'stepIn', stepOut: 'stepOut' }[action]
    if (!command || threadId === undefined) throw new Error(t(M.cannot, action))
    session.state = 'running'
    session.stopped = null
    this.publish()
    await dap.request(command, { threadId })
  }

  /** Stops the focused session. */
  async stop(): Promise<void> {
    if (this.focused) await this.end(this.focused)
  }

  private async end(session: Session): Promise<void> {
    if (session.state === 'ended' || session.ending) return
    session.ending = true
    const dap = session.dap
    // An attached JVM was running before us: leave it running.
    if (dap) await dap.request('disconnect', { terminateDebuggee: !session.attached, restart: false }, 4000).catch(() => {})
    this.finish(session)
  }

  /** Looks at another thread's stack. */
  async selectThread(threadId: number): Promise<void> {
    const { session } = this.live()
    if (session.state !== 'stopped' || !session.stopped) return
    const frames = await this.frames(session, threadId)
    if (!frames.length && session.dap) {
      // A breakpoint suspends only the thread that hit it; this one is still running and has no
      // stack to show. Pause it: its own "stopped" event then brings its frames.
      await session.dap.request('pause', { threadId })
      return
    }
    session.stopped = { ...session.stopped, threadId, frames, frameId: frames[0]?.id ?? null }
    this.publish()
  }

  selectFrame(frameId: number): void {
    const stopped = this.focused?.stopped
    if (!stopped || !stopped.frames.some((f) => f.id === frameId)) return
    stopped.frameId = frameId
    this.publish()
  }

  async scopes(frameId: number): Promise<{ name: string; variablesReference: number; expensive: boolean }[]> {
    const { dap } = this.live()
    return (((await dap.request('scopes', { frameId })).scopes ?? []) as any[]).map((s) => ({ name: String(s.name), variablesReference: Number(s.variablesReference), expensive: !!s.expensive }))
  }

  async variables(reference: number): Promise<{ name: string; value: string; type: string; variablesReference: number; evaluateName?: string }[]> {
    const { dap } = this.live()
    const list = ((await dap.request('variables', { variablesReference: reference })).variables ?? []) as any[]
    // "Lazy" values (an object's toString(), which runs code in the program) come as a reference
    // whose only child is the real value: fetch the first ones right away.
    let budget = 40
    for (const v of list) {
      if (!v.presentationHint?.lazy || !v.variablesReference || budget-- <= 0) continue
      const real = (((await dap.request('variables', { variablesReference: v.variablesReference }, 5000).catch(() => null))?.variables ?? []) as any[])[0]
      if (real) {
        v.value = real.value
        v.variablesReference = real.variablesReference ?? 0
        v.type = real.type ?? v.type
      }
    }
    return list.map((v) => ({
      name: String(v.name),
      value: String(v.value ?? ''),
      type: String(v.type ?? ''),
      variablesReference: Number(v.variablesReference ?? 0),
      ...(v.evaluateName ? { evaluateName: String(v.evaluateName) } : {}),
    }))
  }

  async evaluate(expression: string, context: string, frameId?: number): Promise<{ result: string; type: string; variablesReference: number }> {
    const { session, dap } = this.live()
    const frame = frameId ?? session.stopped?.frameId ?? undefined
    const body = await dap.request('evaluate', { expression, context, ...(frame !== undefined && frame !== null ? { frameId: frame } : {}) })
    return { result: String(body.result ?? ''), type: String(body.type ?? ''), variablesReference: Number(body.variablesReference ?? 0) }
  }

  async setVariable(reference: number, name: string, value: string): Promise<string> {
    const { dap } = this.live()
    return String((await dap.request('setVariable', { variablesReference: reference, name, value })).value ?? value)
  }

  dispose(): void {
    if (this.publishTimer) clearTimeout(this.publishTimer)
    if (this.outputTimer) clearTimeout(this.outputTimer)
    for (const session of this.sessions) {
      if (session.state === 'ended') continue
      void session.dap?.request('disconnect', { terminateDebuggee: !session.attached, restart: false }, 2000).catch(() => {})
      setTimeout(() => session.dap?.close(), 500).unref?.()
      session.server?.close()
    }
  }
}
