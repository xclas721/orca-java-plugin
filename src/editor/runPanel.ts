// Run, debug and test in the editor: breakpoints in the gutter, "Run | Debug" above main methods
// and tests, the line the program is stopped on, and a panel under the editor with the console,
// the call stack and variables, and test results. The session itself lives in the worker
// (worker/runner.ts) and is shared by every tab of the project.

import * as monaco from './monaco'
import type { Range } from '../protocol'
import type { Breakpoint, FileCoverage, Frame, LaunchResult, OutputChunk, RunState, TestItem } from '../worker/runner'
import type { TestNode } from '../worker/junit'
import { messages, t } from '../i18n'
import { outputText, testFailuresText, type AgentTest } from '../agentText'
import { parseHostPort } from '../hostPort'

/** A configuration of .vscode/launch.json, as the worker lists it (op 'configs'). */
type LaunchConfigItem = { index: number; name: string; request: 'launch' | 'attach'; file: string; mainClass: string | null; asksArgs: boolean; target: string | null }

const M = messages({
  // Words shared by the status button, the tabs, the title and the code lenses.
  run: { en: 'Run', zh: '執行' },
  debug: { en: 'Debug', zh: '偵錯' },
  runTest: { en: 'Run Test', zh: '執行測試' },
  debugTest: { en: 'Debug Test', zh: '偵錯測試' },
  running: { en: 'Running', zh: '執行中' },
  debugging: { en: 'Debugging', zh: '偵錯中' },
  paused: { en: 'Paused', zh: '已暫停' },
  pausedReason: { en: 'Paused ({0})', zh: '已暫停（{0}）' },
  starting: { en: 'Starting…', zh: '啟動中…' },
  startFailed: { en: 'Failed to start', zh: '啟動失敗' },
  ended: { en: 'Ended', zh: '已結束' },
  neverRun: { en: 'Nothing has run yet', zh: '還沒執行過' },
  console: { en: 'Console', zh: '主控台' },
  tests: { en: 'Tests', zh: '測試' },
  loading: { en: 'Loading…', zh: '載入中…' },

  // Launching.
  cancel: { en: 'Cancel', zh: '取消' },
  cancelled: { en: 'Cancelled', zh: '已取消' },
  notReady: {
    en: 'Run and debug are not ready yet (try again once the language server has started; see Java: Show Runtime Info for details)',
    zh: '執行與偵錯元件還沒準備好（語言伺服器啟動完成後再試；細節看 Java: Show Runtime Info）',
  },
  buildingDebug: { en: 'Building and starting the debugger…', zh: '正在建置並啟動偵錯工具…' },
  building: { en: 'Building and starting…', zh: '正在建置並啟動…' },
  buildErrorsQuestion: { en: 'The project has build errors. Run anyway?', zh: '專案有編譯錯誤，仍然要執行嗎？' },
  runAnyway: { en: 'Run anyway', zh: '仍然執行' },
  pickMain: { en: 'Select the main class to run', zh: '選擇要執行的 main 類別' },
  noMainInProject: { en: 'No main method found in the project', zh: '專案裡找不到 main 方法' },

  // The menu behind the status button.
  menuContinue: { en: '$(debug-continue) Continue', zh: '$(debug-continue) 繼續' },
  menuStop: { en: '$(debug-stop) Stop', zh: '$(debug-stop) 停止' },
  menuRestart: { en: '$(debug-restart) Restart', zh: '$(debug-restart) 重新啟動' },
  menuHotReplace: { en: '$(zap) Apply Code Changes', zh: '$(zap) 套用程式碼變更' },
  menuHotReplaceHint: { en: 'Load saved method changes without restarting', zh: '不重新啟動，載入已存檔的方法修改' },
  menuRun: { en: "$(play) Run (this file's main class, or pick one)", zh: '$(play) 執行（這個檔案的 main，或選一個）' },
  menuDebug: { en: '$(debug-alt) Debug', zh: '$(debug-alt) 偵錯' },
  menuRunFileTests: { en: '$(beaker) Run tests in this file', zh: '$(beaker) 執行這個檔案的測試' },
  menuCoverageFile: { en: '$(shield) Run tests in this file with coverage', zh: '$(shield) 執行這個檔案的測試並計算涵蓋率' },
  menuCoverageAll: { en: '$(shield) Run all tests with coverage', zh: '$(shield) 執行全部測試並計算涵蓋率' },
  menuCoverageHide: { en: '$(eye-closed) Hide coverage', zh: '$(eye-closed) 隱藏涵蓋率' },
  coverageSummary: { en: '{0}% of lines covered', zh: '涵蓋 {0}% 的行' },
  coverageCovered: { en: 'Run by the tests', zh: '測試有跑到' },
  coveragePartial: { en: 'Run, but a branch was never taken', zh: '有跑到，但有分支沒走過' },
  coverageMissed: { en: 'Never run by the tests', zh: '測試沒跑到' },
  menuRepeatTests: { en: '$(sync) Repeat tests…', zh: '$(sync) 重複執行測試…' },
  menuRepeatTestsHint: { en: 'Find tests that fail only sometimes', zh: '找出時好時壞的測試' },
  repeatAll: { en: 'Every test in this file', zh: '這個檔案的全部測試' },
  repeatWhich: { en: 'Which tests to repeat', zh: '要重複執行哪些測試' },
  repeatHowMany: { en: 'How many times (2–200)', zh: '要跑幾次（2–200）' },
  repeatRange: { en: 'A whole number from 2 to 200', zh: '請輸入 2 到 200 的整數' },
  menuDebugFileTests: { en: '$(debug-alt) Debug tests in this file', zh: '$(debug-alt) 偵錯這個檔案的測試' },
  menuRunAllTests: { en: '$(beaker) Run all tests in the project', zh: '$(beaker) 執行專案的全部測試' },
  menuBuild: { en: '$(tools) Maven/Gradle: Run goal…', zh: '$(tools) Maven／Gradle：執行目標…' },
  menuStopAll: { en: '$(debug-stop) Stop all ({0})', zh: '$(debug-stop) 全部停止（{0}）' },
  menuSwitchSession: { en: '$(list-selection) Show another running program…', zh: '$(list-selection) 顯示另一個執行中的程式…' },
  menuRunWithArgs: { en: '$(play) Run with arguments…', zh: '$(play) 帶參數執行…' },
  menuRunWithArgsHint: { en: 'Remembered for this class', zh: '這個類別會記住' },
  menuAttach: { en: '$(debug-disconnect) Attach to a running JVM…', zh: '$(debug-disconnect) 連線到執行中的 JVM…' },
  menuAddLaunch: { en: '$(gear) Add to launch.json…', zh: '$(gear) 加到 launch.json…' },
  menuAddLaunchHint: { en: 'Arguments, VM options and environment shared with the team', zh: '程式參數、VM 參數、環境變數，和團隊共用' },
  launchJson: { en: 'launch.json · debug', zh: 'launch.json · 偵錯' },
  launchJsonAttach: { en: 'launch.json · attach {0}', zh: 'launch.json · 連線 {0}' },
  launchJsonErrors: { en: 'launch.json could not be read: {0}', zh: '無法讀取 launch.json：{0}' },
  launchIgnored: { en: 'launch.json: not used here: {0}', zh: 'launch.json：這裡不使用 {0}' },
  askArgs: { en: 'Program arguments for {0}', zh: '{0} 的程式參數' },
  argsPrompt: { en: 'Program arguments for {0} (empty for none)', zh: '{0} 的程式參數（空白表示沒有）' },
  vmArgsPrompt: { en: 'VM options for {0}, e.g. -Xmx1g -Dprofile=dev (empty for none)', zh: '{0} 的 VM 參數，例如 -Xmx1g -Dprofile=dev（空白表示沒有）' },
  attachPrompt: { en: 'Host and port of the JVM (started with -agentlib:jdwp=transport=dt_socket,server=y,address=5005)', zh: 'JVM 的主機和連接埠（以 -agentlib:jdwp=transport=dt_socket,server=y,address=5005 啟動）' },
  attachInvalid: { en: 'Not a port or host:port', zh: '不是連接埠或 主機:連接埠' },
  attaching: { en: 'Attaching…', zh: '連線中…' },
  addedLaunch: { en: 'Added {0} to {1}', zh: '已把 {0} 加到 {1}' },
  menuShowConsole: { en: '$(terminal) Show console', zh: '$(terminal) 顯示主控台' },
  menuShowTests: { en: '$(checklist) Show test results', zh: '$(checklist) 顯示測試結果' },
  menuPlaceholder: { en: 'Java: Run, debug, test', zh: 'Java：執行、偵錯、測試' },
  noTestsInProject: { en: 'No tests found in the project', zh: '專案裡沒有找到測試' },

  // Maven goals and Gradle tasks.
  noBuildFile: { en: 'This project has no pom.xml or Gradle build file', zh: '這個專案沒有 pom.xml 或 Gradle 建置檔' },
  recentlyUsed: { en: 'Recently used', zh: '最近用過' },
  fromCi: { en: 'What CI runs ({0})', zh: 'CI 跑的指令（{0}）' },
  enterYourOwn: { en: '$(edit) Enter your own…', zh: '$(edit) 自己輸入…' },
  exampleMaven: { en: 'e.g. clean verify -Pprod -DskipTests', zh: '例如 clean verify -Pprod -DskipTests' },
  exampleGradle: { en: 'e.g. :app:test --tests "*Greeter*"', zh: '例如 :app:test --tests "*Greeter*"' },
  runMavenInTerminal: { en: 'Run a Maven goal in the terminal', zh: '在終端機執行 Maven 目標' },
  runGradleInTerminal: { en: 'Run a Gradle task in the terminal', zh: '在終端機執行 Gradle task' },
  goalArguments: { en: 'Arguments for {0}', zh: '{0} 的參數' },
  allModules: { en: '$(layers) All modules', zh: '$(layers) 全部模組' },
  moduleWithDeps: { en: 'and the modules it depends on', zh: '連同它依賴的模組' },
  whichModule: { en: 'Run “{0}” for which module?', zh: '「{0}」要對哪個模組執行？' },
  ranInTerminal: { en: 'Ran in the terminal: {0}', zh: '已在終端機執行：{0}' },

  // Breakpoints.
  breakpoint: { en: 'Breakpoint', zh: '中斷點' },
  breakpointLog: { en: 'Logpoint: {0}', zh: '記錄點：{0}' },
  breakpointCondition: { en: 'Breakpoint, condition: `{0}`', zh: '中斷點，條件：`{0}`' },
  breakpointHits: { en: 'Breakpoint, stops on hit {0}', zh: '中斷點，第 {0} 次經過時停' },
  hitCount: { en: 'Hit count…', zh: '命中次數…' },
  hitCountHint: { en: 'Stops on the Nth time the line runs', zh: '這一行第 N 次執行時才停' },
  hitCountPrompt: { en: 'Stop on hit number (empty to remove)', zh: '第幾次經過時停（空白表示取消）' },
  hitCountInvalid: { en: 'A whole number, 1 or more', zh: '請輸入 1 以上的整數' },
  breakpointUnverified: { en: 'Breakpoint (not active yet)', zh: '中斷點（還沒生效）' },
  breakpointUnverifiedWhy: { en: 'Breakpoint (not active yet: {0})', zh: '中斷點（還沒生效：{0}）' },
  conditionalBreakpoint: { en: 'Conditional breakpoint…', zh: '條件式中斷點…' },
  conditionalBreakpointHint: { en: 'Stops only when the expression is true', zh: '運算式為 true 時才停' },
  logpoint: { en: 'Logpoint…', zh: '記錄點…' },
  logpointHint: { en: 'Prints a message without stopping; {expression} is replaced by its value', zh: '不停下來，只印一行訊息；{運算式} 會被換成它的值' },
  removeBreakpoint: { en: 'Remove breakpoint', zh: '移除中斷點' },
  breakpointOnLine: { en: 'Breakpoint on line {0}', zh: '第 {0} 行的中斷點' },
  conditionPrompt: { en: 'Condition (a Java expression, e.g. i > 10 && name != null)', zh: '條件（Java 運算式，例如 i > 10 && name != null）' },
  logpointPrompt: { en: 'Logpoint message, e.g. count = {count}', zh: '記錄點訊息，例如 count = {count}' },

  // Marks beside tests.
  testFailed: { en: 'Test failed: {0}', zh: '測試失敗：{0}' },
  testPassed: { en: 'Test passed', zh: '測試通過' },
  testSkipped: { en: 'Test skipped', zh: '測試已跳過' },
  testRunning: { en: 'Test running', zh: '測試執行中' },

  // The panel's toolbar and console.
  tipContinue: { en: 'Continue (F5)', zh: '繼續 (F5)' },
  tipPause: { en: 'Pause', zh: '暫停' },
  tipStepOver: { en: 'Step Over (F10)', zh: '不進入 (F10)' },
  tipStepInto: { en: 'Step Into (F11)', zh: '逐步執行 (F11)' },
  tipStepOut: { en: 'Step Out (Shift+F11)', zh: '跳離 (Shift+F11)' },
  tipRestart: { en: 'Restart', zh: '重新啟動' },
  tipStop: { en: 'Stop (Shift+F5)', zh: '停止 (Shift+F5)' },
  tipSessions: { en: 'Switch programs (running and recently ended)', zh: '切換程式（執行中的和剛結束的）' },
  pickSession: { en: 'Show which program', zh: '要顯示哪個程式' },
  sessionAttached: { en: 'attached', zh: '已連線' },
  tipClearConsole: { en: 'Clear console', zh: '清除主控台' },
  tipCopyConsole: { en: 'Copy the output for an agent', zh: '把輸出複製給 agent' },
  tipCopyTests: { en: 'Copy the failed tests for an agent', zh: '把失敗的測試複製給 agent' },
  evaluatePlaceholder: { en: 'Type an expression and press Enter to evaluate it (e.g. person.getName())', zh: '輸入運算式後按 Enter 評估（例如 person.getName()）' },
  evaluateWhenPaused: { en: 'Expressions can be evaluated here while the program is paused', zh: '程式暫停時可以在這裡評估' },
  sourceNotFound: { en: 'Could not find the source for this line', zh: '找不到這一行對應的原始碼' },

  // Why the program stopped.
  reasonBreakpoint: { en: 'breakpoint', zh: '中斷點' },
  reasonStep: { en: 'step', zh: '逐步執行' },
  reasonException: { en: 'exception', zh: '例外狀況' },
  reasonPause: { en: 'pause', zh: '暫停' },
  reasonEntry: { en: 'entry', zh: '進入點' },

  // The debug view.
  runNotDebug: { en: 'This session is a run, not a debug session', zh: '這次是「執行」，不是偵錯' },
  startDebugHint: { en: 'Press F5 to start debugging; click to the left of a line number to set a breakpoint', zh: '按 F5 開始偵錯；在行號左邊點一下可以設中斷點' },
  programRunning: { en: 'Program running… (it stops at a breakpoint)', zh: '程式執行中…（到中斷點會停下來）' },
  noSource: { en: 'No source', zh: '沒有原始碼' },
  pauseOnUncaught: { en: 'Pause on uncaught exceptions', zh: '未攔截的例外狀況時暫停' },
  pauseOnCaught: { en: 'Pause on caught exceptions too', zh: '已攔截的例外狀況也暫停' },
  variablesWhenPaused: { en: 'Variables are shown while the program is paused', zh: '程式暫停時會顯示變數' },
  doubleClickToChange: { en: '(double-click to change the value)', zh: '（按兩下可以改值）' },
  newValuePrompt: { en: 'New value for {0} (a Java expression)', zh: '{0} 的新值（Java 運算式）' },

  // The tests view.
  selectTest: { en: 'Select a test to see its result', zh: '選一個測試看它的結果' },
  expected: { en: 'Expected: {0}', zh: '預期：{0}' },
  actual: { en: 'Actual: {0}', zh: '實際：{0}' },
  noTestsYet: {
    en: 'No tests have run yet. Click "{0}" above a test class or method, or choose from "▶ {1}" in the status bar',
    zh: '還沒跑過測試。在測試類別或方法上方點「{0}」，或從狀態列的「▶ {1}」選',
  },
  summaryRunning: { en: '{0} · Running: {1} total, {2} passed, {3} failed, {4} skipped', zh: '{0} · 執行中：共 {1}，通過 {2}，失敗 {3}，跳過 {4}' },
  summaryDone: { en: '{0} · Done: {1} total, {2} passed, {3} failed, {4} skipped', zh: '{0} · 完成：共 {1}，通過 {2}，失敗 {3}，跳過 {4}' },

  // Editor actions.
  actionDebug: { en: 'Java: Debug (Start / Continue)', zh: 'Java：偵錯（開始／繼續）' },
  actionRun: { en: 'Java: Run Without Debugging', zh: 'Java：執行但不偵錯' },
  actionStop: { en: 'Java: Stop', zh: 'Java：停止' },
  actionStepOver: { en: 'Java: Step Over', zh: 'Java：不進入' },
  actionStepInto: { en: 'Java: Step Into', zh: 'Java：逐步執行' },
  actionStepOut: { en: 'Java: Step Out', zh: 'Java：跳離' },
  actionToggleBreakpoint: { en: 'Java: Toggle Breakpoint', zh: 'Java：切換中斷點' },
  actionConditionalBreakpoint: { en: 'Java: Add Conditional Breakpoint or Logpoint…', zh: 'Java：新增條件式中斷點或記錄點…' },
  actionRunMenu: { en: 'Java: Run, Debug, Test…', zh: 'Java：執行、偵錯、測試…' },
  actionRunTestsInFile: { en: 'Java: Run Tests in This File', zh: 'Java：執行這個檔案的測試' },
  actionBuildGoal: { en: 'Java: Run Maven Goal / Gradle Task…', zh: 'Java：執行 Maven 目標／Gradle task…' },
  actionShowConsole: { en: 'Java: Show Console', zh: 'Java：顯示主控台' },
})

export type RunHost = {
  editor: monaco.editor.IStandaloneCodeEditor
  /** The tab's own document. */
  model: () => monaco.editor.ITextModel
  /** A `run` request to the worker. */
  call: (op: string, extra?: Record<string, unknown>) => Promise<any>
  open: (uri: string, range: Range | null) => void
  notify: (text: string, error?: boolean) => void
  /** Monaco's quick input service. */
  quick: () => any
  statusButton: HTMLElement
  /** Workspace-relative path of a file URI. */
  relative: (uri: string) => string
  /** Copies text for an agent and says so. */
  copy: (text: string) => Promise<boolean>
}

type View = 'console' | 'debug' | 'tests'
type Variable = { name: string; value: string; type: string; variablesReference: number; children?: Variable[]; expanded?: boolean; loading?: boolean }

const el = (id: string) => document.getElementById(id)!
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}
const sameUri = (a: string | null | undefined, b: monaco.Uri) => !!a && a.toLowerCase() === b.toString(true).toLowerCase()
const lineRange = (line: number): Range => ({ start: { line: line - 1, character: 0 }, end: { line: line - 1, character: 0 } })
const TRACE_LINE = /\(([\w$]+\.java):(\d+)\)/
const STATE_ICON: Record<string, string> = { pending: '○', running: '◐', passed: '✓', failed: '✗', errored: '✗', skipped: '⊘' }
const MAX_CONSOLE_NODES = 6000

export function createRunPanel(host: RunHost) {
  const { editor } = host
  const panel = el('run-panel')
  const tabs = el('run-tabs')
  const title = el('run-title')
  const toolbar = el('run-toolbar')
  const consoleView = el('run-console')
  const consoleOut = el('run-output')
  const consoleInput = el('run-input') as HTMLInputElement
  const debugView = el('run-debug')
  const stackList = el('run-stack')
  const variableList = el('run-variables')
  const testsView = el('run-tests')
  const testList = el('run-test-list')
  const testDetail = el('run-test-detail')

  let state: RunState = { available: false, session: null, sessions: [], tests: null, exceptionBreakpoints: [], notice: null, coverage: null }
  let stateLoaded = false
  let view: View = 'console'
  let breakpoints: Breakpoint[] = []
  let breakpointDecorations: string[] = []
  const stoppedLine = editor.createDecorationsCollection()
  const testMarks = editor.createDecorationsCollection()
  const coverageMarks = editor.createDecorationsCollection()
  /** Which coverage run and file the marks show, so they are fetched once. */
  let coverageShown: string | null = null
  const lensChanged = new monaco.Emitter<void>()
  let lensData: { version: number; mains: { mainClass: string; projectName: string; range?: Range }[]; tests: TestItem[] } | null = null
  let results: TestNode[] = []
  let resultsVersion = -1
  let selectedTest: string | null = null
  let scopes: { name: string; variablesReference: number; children?: Variable[]; expanded?: boolean }[] = []
  let variablesFor: number | null = null
  const expandedPaths = new Set<string>()

  const ownShown = () => editor.getModel() === host.model()
  const fail = (error: unknown) => host.notify(String((error as Error)?.message ?? error), true)

  // ---- launching ------------------------------------------------------------------------------

  async function confirm(question: string, yes: string): Promise<boolean> {
    const picked = (await host.quick().pick([{ label: yes, value: true }, { label: t(M.cancel), value: false }], { placeHolder: question })) as { value?: boolean } | undefined
    return picked?.value === true
  }

  /** Runs a launch request, asking again when the worker needs a decision (build errors, which main class). */
  async function launch(op: 'launch' | 'test' | 'runConfig' | 'attach', extra: Record<string, unknown>, show: View): Promise<void> {
    if (!state.available) {
      const fresh = await host.call('state').catch(() => null)
      if (fresh?.state) applyState(fresh.state)
      if (!state.available) return host.notify(t(M.notReady), true)
    }
    if (op !== 'attach') host.notify(t(extra.debug ? M.buildingDebug : M.building))
    let result: LaunchResult
    try {
      result = (await host.call(op, extra)) as LaunchResult
      if (!result.ok && result.buildErrors) {
        if (!(await confirm(t(M.buildErrorsQuestion), t(M.runAnyway)))) return host.notify(t(M.cancelled))
        result = (await host.call(op, { ...extra, force: true })) as LaunchResult
      }
      if (!result.ok && result.choices?.length) {
        const picked = (await host.quick().pick(
          result.choices.map((c) => ({ label: c.mainClass, description: c.projectName, value: c })),
          { placeHolder: t(M.pickMain), matchOnDescription: true },
        )) as { value?: { mainClass: string; projectName: string } } | undefined
        if (!picked?.value) return host.notify(t(M.cancelled))
        result = (await host.call(op, { ...extra, mainClass: picked.value.mainClass, projectName: picked.value.projectName, force: true })) as LaunchResult
      }
    } catch (error) {
      return fail(error)
    }
    if (!result.ok) return host.notify(result.reason, true)
    const ignored = (result as { ignored?: string[] }).ignored
    host.notify(ignored?.length ? t(M.launchIgnored, ignored.join(', ')) : t(op === 'attach' ? M.debugging : extra.debug ? M.debugging : M.running))
    showView(show)
  }

  const runMain = (debug: boolean, target?: { mainClass: string; projectName: string }) => launch('launch', { debug, ...(target ?? {}) }, 'console')
  const runTests = (debug: boolean, items: TestItem[]) => launch('test', { debug, items: items.map(slim) }, 'tests')
  /** Runs this file's tests, or one of them, many times in a row: which ones fail only sometimes. */
  async function repeatTests(tests: TestItem[]): Promise<void> {
    const methods = tests.flatMap((c) => (c.children ?? []).map((m) => ({ item: m, of: c.label })))
    const target = methods.length
      ? ((await host.quick().pick([{ label: t(M.repeatAll), value: null }, ...methods.map((m) => ({ label: m.item.label, description: m.of, value: m.item }))] as any, { placeHolder: t(M.repeatWhich) })) as { value?: TestItem | null } | undefined)
      : { value: null }
    if (!target) return
    const text = (await host.quick().input({
      prompt: t(M.repeatHowMany),
      value: lastRepeat,
      validateInput: (v: string) => (/^\d+$/.test(v.trim()) && Number(v) >= 2 && Number(v) <= 200 ? null : t(M.repeatRange)),
    } as any)) as string | undefined
    if (!text) return
    lastRepeat = text.trim()
    await launch('test', { debug: false, items: (target.value ? [target.value] : tests).map(slim), repeat: Number(text) }, 'tests')
  }
  let lastRepeat = '10'
  /** Test items without their children, which the worker does not need back. */
  const slim = (item: TestItem): TestItem => ({ ...item, children: undefined })

  async function control(action: string): Promise<void> {
    try {
      await host.call('control', { action })
    } catch (error) {
      fail(error)
    }
  }

  /** F5: continue when stopped, else start debugging this file's main class (or its tests). */
  async function debugOrContinue(): Promise<void> {
    const s = state.session
    if (s && s.state === 'stopped') return control('continue')
    // This file's program is already running: show it. Another program running does not stop F5
    // from starting this one beside it (a server and its client).
    const fileClass = host.model().uri.path.split('/').pop()?.replace(/\.java$/i, '')
    if (s && s.state !== 'ended' && s.title === fileClass) return showView(s.kind === 'debug' ? 'debug' : 'console')
    await startHere(true)
  }

  async function startHere(debug: boolean): Promise<void> {
    const data = await loadLensData().catch(() => null)
    if (data?.tests.length && !data.mains.length) return runTests(debug, data.tests)
    return runMain(debug)
  }

  let recentGoals: string[] = []
  try {
    const stored = JSON.parse(localStorage.getItem('orca-java.recentGoals') ?? '[]')
    if (Array.isArray(stored)) recentGoals = stored.filter((g) => typeof g === 'string').slice(0, 5)
  } catch {
    // No storage in this frame.
  }

  async function menu(): Promise<void> {
    const s = state.session
    const live = !!s && s.state !== 'ended'
    const data = await loadLensData().catch(() => null)
    const items: { label: string; description?: string; run: () => unknown }[] = []
    if (live) {
      if (s!.state === 'stopped') items.push({ label: t(M.menuContinue), description: 'F5', run: () => control('continue') })
      items.push({ label: t(M.menuStop), description: 'Shift+F5', run: () => control('stop') }, { label: t(M.menuRestart), run: () => control('restart') })
      if (s!.kind === 'debug') items.push({ label: t(M.menuHotReplace), description: t(M.menuHotReplaceHint), run: () => control('hotReplace') })
    }
    const liveCount = state.sessions.filter((x) => x.state !== 'ended').length
    if (liveCount > 1) {
      items.push({ label: t(M.menuStopAll, liveCount), run: () => control('stopAll') }, { label: t(M.menuSwitchSession), run: () => pickSession() })
    }
    const configs = (await host.call('configs').catch(() => ({ configs: [], errors: [] }))) as { configs: LaunchConfigItem[]; errors: string[] }
    if (configs.errors.length) host.notify(t(M.launchJsonErrors, configs.errors[0]), true)
    for (const c of configs.configs) {
      items.push({ label: `$(${c.request === 'attach' ? 'debug-disconnect' : 'debug-alt'}) ${c.name}`, description: c.request === 'attach' ? t(M.launchJsonAttach, c.target ?? '') : t(M.launchJson), run: () => runConfig(c) })
    }
    items.push({ label: t(M.menuRun), description: 'Ctrl+F5', run: () => runMain(false) }, { label: t(M.menuDebug), description: 'F5', run: () => runMain(true) })
    items.push({ label: t(M.menuRunWithArgs), description: t(M.menuRunWithArgsHint), run: () => runWithArgs() })
    if (data?.tests.length) {
      items.push({ label: t(M.menuRunFileTests), run: () => runTests(false, data.tests) }, { label: t(M.menuDebugFileTests), run: () => runTests(true, data.tests) })
      items.push({ label: t(M.menuRepeatTests), description: t(M.menuRepeatTestsHint), run: () => repeatTests(data.tests) })
      items.push({ label: t(M.menuCoverageFile), run: () => launch('test', { debug: false, items: data.tests.map(slim), coverage: true }, 'tests') })
    }
    items.push({
      label: t(M.menuRunAllTests),
      run: async () => {
        const projects = ((await host.call('projects')).items ?? []) as TestItem[]
        if (!projects.length) return host.notify(t(M.noTestsInProject), true)
        await runTests(false, projects)
      },
    })
    items.push({
      label: t(M.menuCoverageAll),
      run: async () => {
        const projects = ((await host.call('projects')).items ?? []) as TestItem[]
        if (!projects.length) return host.notify(t(M.noTestsInProject), true)
        await launch('test', { debug: false, items: projects.map(slim), coverage: true }, 'tests')
      },
    })
    if (state.coverage) items.push({ label: t(M.menuCoverageHide), description: t(M.coverageSummary, Math.round((100 * state.coverage.covered) / Math.max(1, state.coverage.total))), run: () => control('clearCoverage') })
    items.push({ label: t(M.menuAttach), run: () => attachMenu() })
    items.push({ label: t(M.menuAddLaunch), description: t(M.menuAddLaunchHint), run: () => addLaunchConfig() })
    items.push({ label: t(M.menuBuild), run: () => buildMenu() })
    items.push({ label: t(M.menuShowConsole), run: () => showView('console') })
    if (state.tests) items.push({ label: t(M.menuShowTests), run: () => showView('tests') })
    const picked = (await host.quick().pick(items, { placeHolder: t(M.menuPlaceholder) })) as { run?: () => unknown } | undefined
    await picked?.run?.()
  }

  async function runConfig(config: LaunchConfigItem): Promise<void> {
    let askedArgs: string | undefined
    if (config.asksArgs) {
      askedArgs = (await host.quick().input({ prompt: t(M.askArgs, config.name), value: lastAsked.get(config.name) ?? '' })) as string | undefined
      if (askedArgs === undefined) return
      lastAsked.set(config.name, askedArgs)
    }
    if (config.request === 'attach') host.notify(t(M.attaching))
    await launch('runConfig', { index: config.index, name: config.name, debug: true, ...(askedArgs !== undefined ? { askedArgs } : {}) }, config.request === 'attach' ? 'debug' : 'console')
  }
  const lastAsked = new Map<string, string>()

  /** The main class to act on: this file's, or one picked from the project. */
  async function pickMain(): Promise<{ mainClass: string; projectName: string } | null> {
    let mains = ((await host.call('mains', {}).catch(() => ({ mains: [] }))).mains ?? []) as { mainClass: string; projectName: string }[]
    if (!mains.length) mains = ((await host.call('mains', { project: true }).catch(() => ({ mains: [] }))).mains ?? []) as { mainClass: string; projectName: string }[]
    if (!mains.length) {
      host.notify(t(M.noMainInProject), true)
      return null
    }
    if (mains.length === 1) return mains[0]
    const picked = (await host.quick().pick(mains.map((m) => ({ label: m.mainClass, description: m.projectName, value: m })), { placeHolder: t(M.pickMain), matchOnDescription: true })) as { value?: { mainClass: string; projectName: string } } | undefined
    return picked?.value ?? null
  }

  async function runWithArgs(): Promise<void> {
    const target = await pickMain()
    if (!target) return
    const name = target.mainClass.split('.').pop()!
    const current = (await host.call('runArgs', { mainClass: target.mainClass })) as { args: string; vmArgs: string }
    const args = (await host.quick().input({ prompt: t(M.argsPrompt, name), value: current.args })) as string | undefined
    if (args === undefined) return
    const vmArgs = (await host.quick().input({ prompt: t(M.vmArgsPrompt, name), value: current.vmArgs })) as string | undefined
    if (vmArgs === undefined) return
    await host.call('runArgs', { mainClass: target.mainClass, set: true, args, vmArgs })
    await runMain(false, target)
  }

  async function attachMenu(): Promise<void> {
    const text = (await host.quick().input({
      prompt: t(M.attachPrompt),
      value: lastAttach,
      validateInput: async (v: string) => (parseHostPort(v) ? undefined : t(M.attachInvalid)),
    })) as string | undefined
    const target = text === undefined ? null : parseHostPort(text)
    if (!target) return
    lastAttach = text!.trim()
    host.notify(t(M.attaching))
    await launch('attach', { ...target }, 'debug')
  }
  let lastAttach = 'localhost:5005'

  async function addLaunchConfig(): Promise<void> {
    const target = await pickMain()
    if (!target) return
    try {
      const { file } = (await host.call('addLaunchConfig', target)) as { file: string }
      host.notify(t(M.addedLaunch, target.mainClass.split('.').pop()!, file))
    } catch (error) {
      fail(error)
    }
  }

  /** Maven goals or Gradle tasks, run in an Orca terminal of the workspace. */
  async function buildMenu(): Promise<void> {
    try {
      const build = (await host.call('buildInfo')).build as { tool: 'maven' | 'gradle'; wrapper: boolean; goals: { goals: string; description: string }[]; modules: string[]; ci?: { goals: string; file: string }[] } | null
      if (!build) return host.notify(t(M.noBuildFile), true)
      const name = build.tool === 'maven' ? (build.wrapper ? 'mvnw' : 'mvn') : build.wrapper ? 'gradlew' : 'gradle'
      const known = new Set(build.goals.map((g) => g.goals))
      const picked = (await host.quick().pick(
        [
          // What CI runs: the same command here, for "passes here, fails on CI".
          ...(build.ci ?? []).map((c) => ({ label: `$(cloud) ${name} ${c.goals}`, description: t(M.fromCi, c.file), goals: c.goals as string | null })),
          ...recentGoals.filter((g) => !known.has(g)).map((g) => ({ label: `$(history) ${name} ${g}`, description: t(M.recentlyUsed), goals: g as string | null })),
          ...build.goals.map((g) => ({ label: `$(play) ${name} ${g.goals}`, description: g.description, goals: g.goals as string | null })),
          { label: t(M.enterYourOwn), description: t(build.tool === 'maven' ? M.exampleMaven : M.exampleGradle), goals: null },
        ],
        { placeHolder: t(build.tool === 'maven' ? M.runMavenInTerminal : M.runGradleInTerminal), matchOnDescription: true },
      )) as { goals: string | null } | undefined
      if (!picked) return
      let goals = picked.goals
      if (goals === null) {
        goals = ((await host.quick().input({ prompt: t(M.goalArguments, name), value: recentGoals[0] ?? '', placeHolder: build.tool === 'maven' ? 'clean install' : 'build' })) as string | undefined)?.trim() ?? ''
        if (!goals) return
      }
      // A multi-module build: all of it, or one module (with the modules it needs).
      let module = ''
      if (build.modules.length) {
        const which = (await host.quick().pick(
          [{ label: t(M.allModules), description: `${name} ${goals}`, module: '' }, ...build.modules.map((m) => ({ label: `$(package) ${m}`, description: build.tool === 'maven' ? t(M.moduleWithDeps) : '', module: m }))],
          { placeHolder: t(M.whichModule, goals), matchOnDescription: false },
        )) as { module?: string } | undefined
        if (!which || which.module === undefined) return
        module = which.module
      }
      const { command } = await host.call('build', { goals, ...(module ? { module } : {}) })
      recentGoals = [goals, ...recentGoals.filter((g) => g !== goals)].slice(0, 5)
      try {
        localStorage.setItem('orca-java.recentGoals', JSON.stringify(recentGoals))
      } catch {
        // Remembering them is a convenience.
      }
      host.notify(t(M.ranInTerminal, command))
    } catch (error) {
      fail(error)
    }
  }

  // ---- breakpoints ----------------------------------------------------------------------------

  function renderBreakpoints(): void {
    const model = host.model()
    breakpointDecorations = model.deltaDecorations(
      breakpointDecorations,
      breakpoints.map((b) => ({
        range: new monaco.Range(b.line, 1, b.line, 1),
        options: {
          description: 'orca-java-breakpoint',
          glyphMarginClassName: `orca-bp${b.verified === false ? ' orca-bp-unverified' : ''}${b.condition || b.hitCondition ? ' orca-bp-conditional' : ''}${b.logMessage ? ' orca-bp-log' : ''}`,
          glyphMarginHoverMessage: { value: b.logMessage ? t(M.breakpointLog, b.logMessage) : b.condition || b.hitCondition ? [b.condition ? t(M.breakpointCondition, b.condition) : '', b.hitCondition ? t(M.breakpointHits, b.hitCondition) : ''].filter(Boolean).join('\n\n') : b.verified === false ? (b.message ? t(M.breakpointUnverifiedWhy, b.message) : t(M.breakpointUnverified)) : t(M.breakpoint) },
          stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
        },
      })),
    )
  }

  async function sendBreakpoints(next: Breakpoint[]): Promise<void> {
    try {
      breakpoints = ((await host.call('setBreakpoints', { breakpoints: next.map(({ line, condition, hitCondition, logMessage }) => ({ line, condition, hitCondition, logMessage })) })).breakpoints ?? []) as Breakpoint[]
      renderBreakpoints()
    } catch (error) {
      fail(error)
    }
  }

  function toggleBreakpoint(line: number): void {
    const without = breakpoints.filter((b) => b.line !== line)
    void sendBreakpoints(without.length === breakpoints.length ? [...breakpoints, { line }] : without)
  }

  async function editBreakpoint(line: number): Promise<void> {
    const existing = breakpoints.find((b) => b.line === line)
    const kind = (await host.quick().pick(
      [
        { label: t(M.conditionalBreakpoint), description: existing?.condition ?? t(M.conditionalBreakpointHint), value: 'condition' },
        { label: t(M.hitCount), description: existing?.hitCondition ?? t(M.hitCountHint), value: 'hits' },
        { label: t(M.logpoint), description: existing?.logMessage ?? t(M.logpointHint), value: 'log' },
        ...(existing ? [{ label: t(M.removeBreakpoint), value: 'remove' }] : []),
      ],
      { placeHolder: t(M.breakpointOnLine, line) },
    )) as { value?: string } | undefined
    if (!kind?.value) return
    const rest = breakpoints.filter((b) => b.line !== line)
    if (kind.value === 'remove') return sendBreakpoints(rest)
    const field = ({ condition: 'condition', hits: 'hitCondition', log: 'logMessage' } as const)[kind.value as 'condition' | 'hits' | 'log']
    const text = (await host.quick().input({
      prompt: t(kind.value === 'condition' ? M.conditionPrompt : kind.value === 'hits' ? M.hitCountPrompt : M.logpointPrompt),
      value: existing?.[field] ?? '',
      ...(kind.value === 'hits' ? { validateInput: async (v: string) => (!v.trim() || /^\s*[1-9]\d*\s*$/.test(v) ? undefined : t(M.hitCountInvalid)) } : {}),
    })) as string | undefined
    if (text === undefined) return
    // Each setting is kept when another one is changed.
    const { verified: _v, message: _m, ...kept } = existing ?? { line }
    await sendBreakpoints([...rest, { ...kept, line, [field]: text.trim() || undefined }])
  }

  editor.onMouseDown((event) => {
    if (event.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN || !ownShown()) return
    const line = event.target.position?.lineNumber
    if (!line) return
    if (event.event.rightButton) void editBreakpoint(line)
    else toggleBreakpoint(line)
  })

  // Lines move as the file is edited: the decorations follow, then the worker is told.
  let driftTimer: ReturnType<typeof setTimeout> | undefined
  editor.onDidChangeModelContent(() => {
    if (!breakpoints.length || !ownShown()) return
    clearTimeout(driftTimer)
    driftTimer = setTimeout(() => {
      const model = host.model()
      const moved = breakpoints.map((b, i) => ({ ...b, line: model.getDecorationRange(breakpointDecorations[i])?.startLineNumber ?? b.line }))
      if (moved.some((b, i) => b.line !== breakpoints[i].line)) void sendBreakpoints(moved)
    }, 600)
  })

  // ---- the stopped line, test marks, lenses ---------------------------------------------------

  const currentFrame = (): Frame | null => {
    const stopped = state.session?.stopped
    return stopped ? stopped.frames.find((f) => f.id === stopped.frameId) ?? stopped.frames[0] ?? null : null
  }

  function renderStoppedLine(): void {
    const model = editor.getModel()
    const frame = currentFrame()
    if (!model || !frame || !sameUri(frame.uri, model.uri) || frame.line < 1 || frame.line > model.getLineCount()) return stoppedLine.clear()
    const top = state.session?.stopped?.frames[0] === frame
    stoppedLine.set([
      {
        range: new monaco.Range(frame.line, 1, frame.line, 1),
        options: { isWholeLine: true, className: top ? 'orca-debug-line' : 'orca-debug-line-caller', glyphMarginClassName: top ? 'orca-debug-arrow' : 'orca-debug-arrow-caller' },
      },
    ])
  }
  editor.onDidChangeModel(() => {
    renderStoppedLine()
    void renderCoverage()
  })

  /** The last coverage run's lines beside the line numbers: green run, yellow a branch never taken, red never run. */
  async function renderCoverage(): Promise<void> {
    const run = state.coverage
    if (!run || !ownShown()) {
      coverageShown = null
      return coverageMarks.clear()
    }
    const uri = host.model().uri.toString(true)
    const wanted = `${run.version}|${uri}`
    if (coverageShown === wanted) return
    coverageShown = wanted
    const lines = ((await host.call('coverage', { uri }).catch(() => null)) as { lines: FileCoverage | null } | null)?.lines ?? null
    if (coverageShown !== wanted) return
    if (!lines) return coverageMarks.clear()
    const mark = (line: number, kind: 'covered' | 'partial' | 'missed') => ({
      range: new monaco.Range(line, 1, line, 1),
      options: {
        isWholeLine: true,
        linesDecorationsClassName: `orca-cov orca-cov-${kind}`,
        linesDecorationsTooltip: t(kind === 'covered' ? M.coverageCovered : kind === 'partial' ? M.coveragePartial : M.coverageMissed),
        ...(kind === 'missed' ? { overviewRuler: { color: 'rgba(248, 81, 73, .7)', position: monaco.editor.OverviewRulerLane.Left } } : {}),
      },
    })
    coverageMarks.set([...lines.covered.map((l) => mark(l, 'covered')), ...lines.partial.map((l) => mark(l, 'partial')), ...lines.missed.map((l) => mark(l, 'missed'))])
  }

  async function loadLensData(): Promise<NonNullable<typeof lensData>> {
    const model = host.model()
    const version = model.getVersionId()
    if (lensData?.version === version) return lensData
    const [mains, tests] = await Promise.all([host.call('mains').then((r) => r.mains ?? [], () => []), host.call('tests').then((r) => r.items ?? [], () => [])])
    // Only main methods written in this file get a lens (the worker falls back to the project's).
    lensData = { version, mains: (mains as { mainClass: string; projectName: string; range?: Range }[]).filter((m) => m.range), tests: tests as TestItem[] }
    renderTestMarks()
    return lensData
  }

  const flatTests = (items: TestItem[]): TestItem[] => items.flatMap((item) => [item, ...flatTests(item.children ?? [])])

  /** The result of the last run for a test item of this file. */
  function resultOf(item: TestItem): TestNode | undefined {
    const hash = item.fullName.indexOf('#')
    if (hash < 0) return results.find((r) => r.suite && r.className === item.fullName)
    const className = item.fullName.slice(0, hash)
    const method = item.fullName.slice(hash + 1).replace(/\(.*$/, '')
    return results.find((r) => !r.suite && r.className === className && r.method?.replace(/\(.*$/, '') === method)
  }

  function renderTestMarks(): void {
    if (!ownShown() || !lensData) return testMarks.clear()
    testMarks.set(
      flatTests(lensData.tests).flatMap((item) => {
        const result = resultOf(item)
        const range = item.range as Range | undefined
        if (!result || !range || result.state === 'pending') return []
        const failed = result.state === 'failed' || result.state === 'errored'
        return [
          {
            range: new monaco.Range(range.start.line + 1, 1, range.start.line + 1, 1),
            options: {
              glyphMarginClassName: `orca-test-mark orca-test-${failed ? 'failed' : result.state}`,
              glyphMarginHoverMessage: { value: failed ? t(M.testFailed, result.message ?? '') : t(result.state === 'passed' ? M.testPassed : result.state === 'skipped' ? M.testSkipped : M.testRunning) },
            },
          },
        ]
      }),
    )
  }

  monaco.editor.registerCommand('orca-java.runMain', (_accessor, debug: boolean, target: { mainClass: string; projectName: string }) => void runMain(debug, target))
  monaco.editor.registerCommand('orca-java.runTest', (_accessor, debug: boolean, item: TestItem) => void runTests(debug, [item]))
  monaco.languages.registerCodeLensProvider('java', {
    onDidChange: lensChanged.event as any,
    provideCodeLenses: async (model) => {
      if (model !== host.model() || !state.available) return { lenses: [], dispose() {} }
      const data = await loadLensData().catch(() => null)
      if (!data || model.isDisposed()) return { lenses: [], dispose() {} }
      const at = (range: Range) => new monaco.Range(range.start.line + 1, 1, range.start.line + 1, 1)
      const lenses: monaco.languages.CodeLens[] = []
      for (const main of data.mains) {
        const target = { mainClass: main.mainClass, projectName: main.projectName }
        lenses.push({ range: at(main.range!), command: { id: 'orca-java.runMain', title: `▶ ${t(M.run)}`, arguments: [false, target] } }, { range: at(main.range!), command: { id: 'orca-java.runMain', title: t(M.debug), arguments: [true, target] } })
      }
      for (const item of flatTests(data.tests)) {
        const range = item.range as Range | undefined
        if (!range) continue
        const result = resultOf(item)
        const mark = result && result.state !== 'pending' ? `${STATE_ICON[result.state]} ` : '▶ '
        lenses.push({ range: at(range), command: { id: 'orca-java.runTest', title: `${mark}${t(M.runTest)}`, arguments: [false, slim(item)] } }, { range: at(range), command: { id: 'orca-java.runTest', title: t(M.debugTest), arguments: [true, slim(item)] } })
      }
      return { lenses, dispose() {} }
    },
  })

  // While stopped, hovering a name shows its value.
  monaco.languages.registerHoverProvider('java', {
    provideHover: async (model, position) => {
      if (state.session?.state !== 'stopped') return null
      const word = model.getWordAtPosition(position)
      if (!word || !/^[A-Za-z_$][\w$]*$/.test(word.word)) return null
      // `a.b.c` up to the hovered part, when it is a plain member chain.
      const before = model.getLineContent(position.lineNumber).slice(0, word.endColumn - 1)
      const chain = /(?:\bthis\.)?(?:[A-Za-z_$][\w$]*\.)*[A-Za-z_$][\w$]*$/.exec(before)?.[0] ?? word.word
      try {
        const value = (await host.call('evaluate', { expression: chain, context: 'hover' })) as { result: string; type: string }
        if (!value?.result) return null
        return { range: new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn), contents: [{ value: '```java\n' + `${value.type ? value.type + ' ' : ''}${chain} = ${value.result.slice(0, 2000)}` + '\n```' }] }
      } catch {
        return null
      }
    },
  })

  // ---- the panel ------------------------------------------------------------------------------

  function showView(next: View): void {
    view = next
    panel.hidden = false
    render()
    if (next === 'tests') void loadResults()
  }

  function hide(): void {
    panel.hidden = true
    editor.focus()
  }

  const button = (label: string, tip: string, action: () => unknown, enabled = true) => {
    const b = make('button', 'run-button', label)
    b.type = 'button'
    b.title = tip
    b.disabled = !enabled
    b.onclick = () => void action()
    return b
  }

  function render(): void {
    const s = state.session
    const live = !!s && s.state !== 'ended'
    const stopped = s?.state === 'stopped'
    // The status bar tells whether anything runs, also when the panel shows a program that ended.
    const liveOnes = state.sessions.filter((x) => x.state !== 'ended')
    const shown = live ? s! : liveOnes[liveOnes.length - 1]
    host.statusButton.textContent = (shown ? (shown.state === 'stopped' ? `⏸ ${t(M.paused)}` : shown.kind === 'debug' ? `🐞 ${t(M.debugging)}` : `▶ ${t(M.running)}`) : `▶ ${t(M.run)}`) + (liveOnes.length > 1 ? ` ×${liveOnes.length}` : '')
    host.statusButton.classList.toggle('active', liveOnes.length > 0)
    renderStoppedLine()
    if (panel.hidden) return
    const names: [View, string][] = [['console', t(M.console)], ['debug', t(M.debug)], ['tests', state.tests ? `${t(M.tests)} ${summaryText()}` : t(M.tests)]]
    tabs.replaceChildren(
      ...names.map(([id, label]) => {
        const b = make('button', 'tree-mode', label)
        b.type = 'button'
        b.setAttribute('aria-pressed', String(id === view))
        b.onclick = () => showView(id)
        return b
      }),
    )
    title.textContent = s ? `${s.title} · ${{ starting: t(M.starting), running: t(s.kind === 'debug' ? M.debugging : M.running), stopped: t(M.pausedReason, reasonText(s.stopped?.reason)), ended: t(s.error ? M.startFailed : M.ended) }[s.state]}` : t(M.neverRun)
    title.title = s?.stopped?.text || title.textContent
    toolbar.replaceChildren(
      ...(live && s!.kind === 'debug'
        ? [
            stopped ? button('▶', t(M.tipContinue), () => control('continue')) : button('⏸', t(M.tipPause), () => control('pause')),
            button('⤼', t(M.tipStepOver), () => control('next'), stopped),
            button('↓', t(M.tipStepInto), () => control('stepIn'), stopped),
            button('↑', t(M.tipStepOut), () => control('stepOut'), stopped),
          ]
        : []),
      ...(state.sessions.length > 1 ? [button(`⇅ ${state.sessions.length}`, t(M.tipSessions), () => pickSession())] : []),
      ...(s ? [button('⟳', t(M.tipRestart), () => control('restart'))] : []),
      ...(live ? [button('■', t(M.tipStop), () => control('stop'))] : []),
      ...(view === 'tests' && state.tests ? [button('⧉', t(M.tipCopyTests), async () => host.copy(await testsText()))] : []),
      ...(view === 'console' ? [button('⧉', t(M.tipCopyConsole), () => host.copy(consoleText()), consoleOut.childElementCount > 0)] : []),
      button('🗑', t(M.tipClearConsole), () => consoleOut.replaceChildren()),
    )
    consoleView.hidden = view !== 'console'
    debugView.hidden = view !== 'debug'
    testsView.hidden = view !== 'tests'
    consoleInput.hidden = !(live && s!.kind === 'debug')
    consoleInput.placeholder = t(stopped ? M.evaluatePlaceholder : M.evaluateWhenPaused)
    if (view === 'debug') renderDebug()
    if (view === 'tests') renderTests()
  }

  const sessionStateText = (x: { state: string; kind: string; failed?: boolean; error?: string | null }) =>
    ({ starting: t(M.starting), running: t(x.kind === 'debug' ? M.debugging : M.running), stopped: t(M.paused), ended: t(x.failed || x.error ? M.startFailed : M.ended) } as Record<string, string>)[x.state] ?? x.state

  async function pickSession(): Promise<void> {
    const picked = (await host.quick().pick(
      [...state.sessions].reverse().map((x) => ({ label: `${x.id === state.session?.id ? '$(check) ' : ''}${x.title}`, description: [sessionStateText(x), x.attached ? t(M.sessionAttached) : ''].filter(Boolean).join(' · '), id: x.id })),
      { placeHolder: t(M.pickSession) },
    )) as { id?: number } | undefined
    if (picked?.id !== undefined) await host.call('focus', { id: picked.id }).catch(fail)
  }

  const reasonText = (reason?: string) => {
    const known = ({ breakpoint: M.reasonBreakpoint, step: M.reasonStep, exception: M.reasonException, pause: M.reasonPause, entry: M.reasonEntry } as Record<string, (typeof M)[keyof typeof M] | undefined>)[reason ?? '']
    return known ? t(known) : reason ?? ''
  }

  function summaryText(): string {
    const sum = state.tests?.summary
    if (!sum) return ''
    return `${sum.running ? '◐ ' : ''}✓${sum.passed}${sum.failed ? ` ✗${sum.failed}` : ''}${sum.skipped ? ` ⊘${sum.skipped}` : ''}`
  }

  // ---- console --------------------------------------------------------------------------------

  function append(chunks: OutputChunk[]): void {
    const follow = consoleOut.scrollTop + consoleOut.clientHeight >= consoleOut.scrollHeight - 30
    for (const chunk of chunks) {
      // One element per line, so stack trace lines can be clicked.
      for (const piece of chunk.text.split(/(?<=\n)/)) {
        const span = make('span', `run-out run-out-${chunk.category === 'stderr' ? 'stderr' : chunk.category === 'stdout' ? 'stdout' : chunk.category}`, piece)
        if (TRACE_LINE.test(piece)) span.classList.add('run-trace')
        consoleOut.append(span)
      }
    }
    while (consoleOut.childElementCount > MAX_CONSOLE_NODES) consoleOut.firstElementChild!.remove()
    if (follow) consoleOut.scrollTop = consoleOut.scrollHeight
  }

  async function openTrace(line: string): Promise<void> {
    try {
      const location = ((await host.call('locate', { line })).location ?? null) as { uri: string; line: number } | null
      if (location) host.open(location.uri, lineRange(location.line))
      else host.notify(t(M.sourceNotFound))
    } catch (error) {
      fail(error)
    }
  }
  const traceClick = (event: MouseEvent) => {
    const target = (event.target as HTMLElement).closest('.run-trace')
    if (target?.textContent) void openTrace(target.textContent)
  }
  consoleOut.addEventListener('click', traceClick)
  testDetail.addEventListener('click', traceClick)

  const history: string[] = []
  let historyAt = 0
  consoleInput.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      historyAt = Math.max(0, Math.min(history.length, historyAt + (event.key === 'ArrowUp' ? -1 : 1)))
      consoleInput.value = history[historyAt] ?? ''
      return event.preventDefault()
    }
    if (event.key !== 'Enter') return
    const expression = consoleInput.value.trim()
    if (!expression) return
    history.push(expression)
    historyAt = history.length
    consoleInput.value = ''
    append([{ category: 'input', text: `> ${expression}\n` }])
    host.call('evaluate', { expression, context: 'repl' }).then(
      (value: { result: string; type: string }) => {
        append([{ category: 'result', text: `${value.result}\n` }])
        // The expression may have changed something.
        if (view === 'debug') void loadVariables(true)
      },
      (error) => append([{ category: 'stderr', text: `${String(error?.message ?? error)}\n` }]),
    )
  })

  // ---- debug view -----------------------------------------------------------------------------

  async function loadVariables(force = false): Promise<void> {
    const frame = currentFrame()
    if (!frame) {
      scopes = []
      variablesFor = null
      return renderDebug()
    }
    if (!force && variablesFor === frame.id) return
    variablesFor = frame.id
    try {
      const found = ((await host.call('frame', { frameId: frame.id })).scopes ?? []) as { name: string; variablesReference: number }[]
      if (variablesFor !== frame.id) return
      scopes = found.map((s) => ({ ...s }))
      // The first scope (locals) opens by itself; deeper nodes reopen if they were open before the step.
      await Promise.all(scopes.map((scope, i) => (i === 0 || expandedPaths.has(scope.name) ? expandNode(scope, scope.name) : undefined)))
    } catch (error) {
      scopes = []
      host.notify(String((error as Error)?.message ?? error), true)
    }
    renderDebug()
  }

  async function expandNode(node: { variablesReference: number; children?: Variable[]; expanded?: boolean }, path: string): Promise<void> {
    node.expanded = true
    expandedPaths.add(path)
    node.children = (((await host.call('variables', { reference: node.variablesReference })).variables ?? []) as Variable[]).map((v) => ({ ...v }))
    await Promise.all(node.children.filter((child) => child.variablesReference && expandedPaths.has(`${path}/${child.name}`)).map((child) => expandNode(child, `${path}/${child.name}`).catch(() => {})))
  }

  function renderDebug(): void {
    if (view !== 'debug' || panel.hidden) return
    const s = state.session
    const stopped = s?.stopped
    stackList.replaceChildren()
    variableList.replaceChildren()
    if (!s || s.state === 'ended' || s.kind !== 'debug') {
      stackList.append(make('div', 'tree-note', t(s && s.state !== 'ended' ? M.runNotDebug : M.startDebugHint)))
    } else if (!stopped) {
      stackList.append(make('div', 'tree-note', t(M.programRunning)))
    } else {
      if (stopped.text) stackList.append(make('div', 'run-exception', stopped.text))
      if (s.threads.length > 1) {
        const select = make('select', 'run-threads')
        for (const thread of s.threads) {
          const option = make('option', '', thread.name)
          option.value = String(thread.id)
          option.selected = thread.id === stopped.threadId
          select.append(option)
        }
        select.onchange = () => void host.call('thread', { threadId: Number(select.value) }).catch(fail)
        stackList.append(select)
      }
      for (const frame of stopped.frames) {
        const row = make('div', `tree-row${frame.id === stopped.frameId ? ' selected' : ''}${frame.uri ? '' : ' run-nosource'}`)
        row.append(make('span', 'tree-name', frame.name), make('span', 'tree-detail', frame.file ? `${frame.file}:${frame.line}` : ''))
        row.title = frame.uri ? `${frame.name}  ${frame.file}:${frame.line}` : t(M.noSource)
        row.onclick = () => {
          variablesFor = null
          void host.call('frame', { frameId: frame.id }).catch(() => {})
          if (frame.uri) host.open(frame.uri, lineRange(frame.line))
        }
        stackList.append(row)
      }
    }
    const filters = make('div', 'run-filters')
    for (const [id, label] of [['uncaught', t(M.pauseOnUncaught)], ['caught', t(M.pauseOnCaught)]] as const) {
      const box = make('input')
      box.type = 'checkbox'
      box.checked = state.exceptionBreakpoints.includes(id)
      box.onchange = () => {
        const next = new Set(state.exceptionBreakpoints)
        if (box.checked) next.add(id)
        else next.delete(id)
        void host.call('exceptionBreakpoints', { filters: [...next] }).catch(fail)
      }
      const wrap = make('label', 'run-filter')
      wrap.append(box, document.createTextNode(label))
      filters.append(wrap)
    }
    stackList.append(filters)

    if (!stopped) return void variableList.append(make('div', 'tree-note', t(M.variablesWhenPaused)))
    const row = (node: Variable | (typeof scopes)[number], depth: number, path: string, parent: number | null) => {
      const expandable = node.variablesReference > 0
      const line = make('div', 'tree-row')
      line.style.paddingLeft = `${4 + depth * 14}px`
      const chevron = make('span', 'tree-chevron' + (expandable ? ` codicon codicon-chevron-${node.expanded ? 'down' : 'right'}` : ''))
      line.append(chevron, make('span', 'run-var-name', node.name))
      if ('value' in node) {
        line.append(make('span', 'run-var-value', ` = ${node.value}`))
        line.title = `${node.type ? node.type + ' ' : ''}${node.name} = ${node.value}\n${t(M.doubleClickToChange)}`
        line.ondblclick = async () => {
          if (parent === null) return
          const text = (await host.quick().input({ prompt: t(M.newValuePrompt, node.name), value: node.value })) as string | undefined
          if (text === undefined) return
          host.call('setVariable', { reference: parent, name: node.name, value: text }).then(() => loadVariables(true), fail)
        }
      }
      line.onclick = () => {
        if (!expandable) return
        if (node.expanded) {
          node.expanded = false
          expandedPaths.delete(path)
          renderDebug()
        } else void expandNode(node, path).then(renderDebug, fail)
      }
      variableList.append(line)
      if (node.expanded) for (const child of node.children ?? []) row(child, depth + 1, `${path}/${child.name}`, node.variablesReference)
    }
    for (const scope of scopes) row(scope, 0, scope.name, null)
    if (!scopes.length) variableList.append(make('div', 'tree-note', t(M.loading)))
  }

  // ---- tests view -----------------------------------------------------------------------------

  let resultsTimer: ReturnType<typeof setTimeout> | undefined
  async function loadResults(): Promise<void> {
    const version = state.tests?.version ?? -1
    if (version === resultsVersion) return renderTests()
    try {
      results = ((await host.call('results')).nodes ?? []) as TestNode[]
      resultsVersion = version
    } catch {
      return
    }
    renderTests()
    renderTestMarks()
    lensChanged.fire()
  }

  function renderDetail(node: TestNode | undefined): void {
    testDetail.replaceChildren()
    if (!node) return void testDetail.append(make('div', 'tree-note', t(M.selectTest)))
    testDetail.append(make('div', 'run-test-title', `${STATE_ICON[node.state]} ${node.display || node.name}${node.durationMs !== undefined ? `  ${node.durationMs} ms` : ''}`))
    if (node.expected !== undefined || node.actual !== undefined) {
      testDetail.append(make('div', 'run-expected', t(M.expected, node.expected ?? '')), make('div', 'run-actual', t(M.actual, node.actual ?? '')))
    }
    for (const line of (node.trace ?? node.message ?? '').split('\n')) {
      if (!line) continue
      testDetail.append(make('div', `run-out${TRACE_LINE.test(line) ? ' run-trace' : ''}`, line))
    }
  }

  function renderTests(): void {
    if (view !== 'tests' || panel.hidden) return
    testList.replaceChildren()
    const tests = state.tests
    if (!tests) {
      testList.append(make('div', 'tree-note', t(M.noTestsYet, t(M.runTest), t(M.run))))
      return renderDetail(undefined)
    }
    const sum = tests.summary
    testList.append(make('div', 'run-summary', `${t(sum.running ? M.summaryRunning : M.summaryDone, tests.title, sum.total, sum.passed, sum.failed, sum.skipped)}${sum.durationMs !== null ? ` · ${sum.durationMs} ms` : ''}`))
    const byParent = new Map<string | null, TestNode[]>()
    const known = new Set(results.map((r) => r.id))
    for (const node of results) {
      const parent = node.parent && known.has(node.parent) ? node.parent : null
      byParent.set(parent, [...(byParent.get(parent) ?? []), node])
    }
    const stateOf = (node: TestNode): string => {
      if (!node.suite) return node.state
      const kids = (byParent.get(node.id) ?? []).map(stateOf)
      if (kids.some((k) => k === 'failed' || k === 'errored') || node.state === 'failed' || node.state === 'errored') return 'failed'
      if (kids.some((k) => k === 'running')) return 'running'
      if (kids.length && kids.every((k) => k === 'skipped')) return 'skipped'
      if (kids.some((k) => k === 'pending')) return 'pending'
      return kids.length ? 'passed' : node.state
    }
    const walk = (parent: string | null, depth: number) => {
      for (const node of byParent.get(parent) ?? []) {
        const status = stateOf(node)
        const row = make('div', `tree-row run-test-${status}${node.id === selectedTest ? ' selected' : ''}`)
        row.style.paddingLeft = `${6 + depth * 14}px`
        row.append(make('span', 'run-test-icon', STATE_ICON[status] ?? '○'), make('span', 'tree-name', node.display || node.name), make('span', 'tree-detail', node.durationMs !== undefined && !node.suite ? `${node.durationMs} ms` : ''))
        row.title = node.message ?? node.name
        row.onclick = () => {
          selectedTest = node.id
          renderTests()
        }
        row.ondblclick = () => void goToTest(node)
        testList.append(row)
        walk(node.id, depth + 1)
      }
    }
    walk(null, 0)
    const chosen = results.find((r) => r.id === selectedTest) ?? results.find((r) => r.state === 'failed' || r.state === 'errored')
    renderDetail(chosen)
  }

  // ---- copy for an agent ----------------------------------------------------------------------

  const consoleText = () => outputText([...consoleOut.children].map((n) => n.textContent ?? '').join(''))

  /** The run's failed tests, each with its own file and line when the trace names it. */
  async function testsText(): Promise<string> {
    await loadResults()
    const tests = state.tests
    if (!tests) return ''
    const failed = results.filter((r) => !r.suite && (r.state === 'failed' || r.state === 'errored'))
    const located: AgentTest[] = await Promise.all(
      failed.map(async (node) => {
        const simple = node.className?.split('.').pop()?.split('$')[0]
        const own = simple ? (node.trace ?? '').split('\n').find((l) => l.includes(`(${simple}.java:`)) : undefined
        let location: string | undefined
        if (own) {
          const found = ((await host.call('locate', { line: own }).catch(() => null))?.location ?? null) as { uri: string; line: number } | null
          if (found) location = `${host.relative(found.uri)}:${found.line}`
        }
        return { name: node.name, className: node.className, method: node.method, state: node.state, message: node.message, trace: node.trace, expected: node.expected, actual: node.actual, location }
      }),
    )
    return testFailuresText({ title: tests.title, summary: tests.summary, tests: located })
  }

  /** Opens the test's source: the first trace line inside the test class, else the class itself. */
  async function goToTest(node: TestNode): Promise<void> {
    const simple = node.className?.split('.').pop()?.split('$')[0]
    const own = simple ? (node.trace ?? '').split('\n').find((l) => l.includes(`(${simple}.java:`)) : undefined
    if (own) return openTrace(own)
    if (node.className) await openTrace(`at ${node.className}.${node.method?.replace(/\(.*$/, '') ?? '<init>'}(${simple}.java:1)`)
  }

  // ---- state from the worker ------------------------------------------------------------------

  function applyState(next: RunState): void {
    const before = state
    state = next
    // A notice from before this tab attached is old news.
    if (stateLoaded && next.notice && next.notice.id !== before.notice?.id) host.notify(next.notice.text, next.notice.error)
    stateLoaded = true
    if (next.coverage?.version !== before.coverage?.version) void renderCoverage()
    if (before.available !== next.available) lensChanged.fire()
    const frame = currentFrame()
    if (next.session?.state === 'stopped') {
      if (before.session?.state !== 'stopped' && !panel.hidden && view === 'console') view = 'debug'
      if (frame && variablesFor !== frame.id) void loadVariables()
    } else {
      variablesFor = null
      scopes = []
      // Nothing left to inspect: the program's output is what matters now.
      if (next.session?.state === 'ended' && before.session?.id === next.session.id && before.session.state !== 'ended' && view === 'debug') view = 'console'
    }
    // Every program that just ended, focused or not (the status bar said "Running" since its launch).
    for (const x of next.sessions) {
      const was = before.sessions.find((b) => b.id === x.id)
      if (x.state === 'ended' && was && was.state !== 'ended') host.notify(`${x.title} · ${t(x.failed ? M.startFailed : M.ended)}`, x.failed)
    }
    // A session that just started as a debug session brings the panel up once it stops somewhere.
    if (next.session?.state === 'stopped' && before.session?.state !== 'stopped' && panel.hidden) showView('debug')
    if (next.tests && next.tests.version !== resultsVersion) {
      clearTimeout(resultsTimer)
      resultsTimer = setTimeout(() => void loadResults(), 250)
    }
    render()
  }

  el('run-close').onclick = hide
  host.statusButton.onclick = () => void menu()

  const actions: { id: string; label: string; keys?: number[]; run: () => unknown; menu?: boolean }[] = [
    { id: 'orca-java.debug', label: t(M.actionDebug), keys: [monaco.KeyCode.F5], run: debugOrContinue },
    { id: 'orca-java.run', label: t(M.actionRun), keys: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.F5], run: () => startHere(false) },
    { id: 'orca-java.stop', label: t(M.actionStop), keys: [monaco.KeyMod.Shift | monaco.KeyCode.F5], run: () => control('stop') },
    { id: 'orca-java.stepOver', label: t(M.actionStepOver), keys: [monaco.KeyCode.F10], run: () => control('next') },
    { id: 'orca-java.stepInto', label: t(M.actionStepInto), keys: [monaco.KeyCode.F11], run: () => control('stepIn') },
    { id: 'orca-java.stepOut', label: t(M.actionStepOut), keys: [monaco.KeyMod.Shift | monaco.KeyCode.F11], run: () => control('stepOut') },
    { id: 'orca-java.toggleBreakpoint', label: t(M.actionToggleBreakpoint), keys: [monaco.KeyCode.F9], run: () => ownShown() && toggleBreakpoint(editor.getPosition()?.lineNumber ?? 1), menu: true },
    { id: 'orca-java.conditionalBreakpoint', label: t(M.actionConditionalBreakpoint), run: () => ownShown() && editBreakpoint(editor.getPosition()?.lineNumber ?? 1) },
    { id: 'orca-java.runMenu', label: t(M.actionRunMenu), run: menu },
    { id: 'orca-java.runTestsInFile', label: t(M.actionRunTestsInFile), run: async () => runTests(false, (await loadLensData()).tests) },
    { id: 'orca-java.buildGoal', label: t(M.actionBuildGoal), run: buildMenu },
    { id: 'orca-java.showConsole', label: t(M.actionShowConsole), run: () => showView('console') },
  ]
  for (const action of actions) {
    editor.addAction({ id: action.id, label: action.label, keybindings: action.keys, ...(action.menu ? { contextMenuGroupId: 'navigation', contextMenuOrder: 20 } : {}), run: () => void action.run() })
  }

  return {
    /** Development: the texts the copy buttons give. */
    agentTexts: async () => ({ console: consoleText(), tests: await testsText() }),
    /** Loads the project's current session, this file's breakpoints and the console so far. */
    async init(): Promise<void> {
      const snapshot = (await host.call('state')) as { state: RunState; breakpoints: Breakpoint[]; output: OutputChunk[] }
      breakpoints = snapshot.breakpoints ?? []
      renderBreakpoints()
      append(snapshot.output ?? [])
      applyState(snapshot.state)
    },
    onState: applyState,
    onOutput(params: { chunks: OutputChunk[]; reset?: boolean }): void {
      if (params.reset) consoleOut.replaceChildren()
      append(params.chunks ?? [])
    },
    onBreakpoints(params: { uri: string; breakpoints: Breakpoint[] }): void {
      if (!sameUri(params.uri, host.model().uri)) return
      breakpoints = params.breakpoints ?? []
      renderBreakpoints()
    },
    /** The language server finished starting: lenses can be computed now. */
    refresh(): void {
      lensData = null
      void host.call('state').then((snapshot) => {
        applyState(snapshot.state)
        lensChanged.fire()
      }, () => {})
    },
    /** Development: what is on screen. */
    report: () => ({
      view: panel.hidden ? null : view,
      title: title.textContent,
      status: host.statusButton.textContent,
      breakpoints: breakpoints.map((b) => `${b.line}${b.verified === false ? '?' : ''}${b.condition ? ` if ${b.condition}` : ''}${b.hitCondition ? ` hit ${b.hitCondition}` : ''}`),
      stoppedLine: stoppedLine.getRanges().map((r) => r.startLineNumber),
      console: consoleOut.textContent?.slice(-400),
      stack: [...stackList.querySelectorAll('.tree-row')].map((n) => (n as HTMLElement).innerText.replace(/\s+/g, ' ')).slice(0, 8),
      variables: [...variableList.querySelectorAll('.tree-row')].map((n) => (n as HTMLElement).innerText.replace(/\s+/g, ' ')).slice(0, 20),
      tests: [...testList.children].map((n) => (n as HTMLElement).innerText.replace(/\s+/g, ' ')).slice(0, 20),
      testDetail: testDetail.textContent?.slice(0, 300),
      lenses: [...document.querySelectorAll('.codelens-decoration')].map((n) => (n as HTMLElement).innerText.replace(/\s+/g, ' ')).slice(0, 12),
    }),
    /** Development: act like the person would. */
    act(what: string, arg?: unknown): void {
      if (what === 'toggleBreakpoint') toggleBreakpoint(Number(arg))
      else if (what === 'editBreakpoint') void editBreakpoint(Number(arg))
      else if (what === 'show') showView(arg as View)
      else if (what === 'debug') void runMain(true)
      else if (what === 'run') void runMain(false)
      else if (what === 'build') void host.call('build', { goals: String(arg) }).then((r) => host.notify(t(M.ranInTerminal, r.command)), fail)
      else if (what === 'tests') void loadLensData().then((d) => runTests(false, d.tests))
      else if (what === 'expand') (([...variableList.querySelectorAll('.tree-row')] as HTMLElement[]).find((n) => n.innerText.includes(String(arg))))?.click()
      else if (what === 'evaluate') {
        consoleInput.value = String(arg)
        consoleInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
      } else void control(what)
    },
  }
}
