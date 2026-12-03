import * as monaco from './monaco'
import { APPLY_EDITS, BREAKPOINTS, DEBUG, FILES_CHANGED, PROBLEMS, REVEAL, RUN, RUN_OUTPUT, SAVE_ACTIONS, STATUS, type AttachOutput, type DebugParams, type OpenOutput, type Range, type ReadOutput, type StatusParams } from '../protocol'
import { JAVA_CLIENT_COMMANDS, registerJavaCommands } from './javaCommands'
import { registerWorkspaceSymbols } from './symbols'
import { createTreePanel, type Library, type PanelState } from './treePanel'
import { createSymbolSource } from './outline'
import { createBreadcrumbs } from './breadcrumbs'
import { CLIENT_ID, OrcaBridgeTransport } from './transport'
import { registerServerMenu } from './serverMenu'
import { createRunPanel } from './runPanel'
import { copyForAgent, registerAgentCopy, type ApiChangesResult } from './agentCopy'
import { createEditorAssist } from './editorAssist'
import { applyTheme } from './theme'
import { language, messages, t } from '../i18n'
import { IQuickInputService } from '@monaco/platform/quickinput/common/quickInput.js'
import { ICommandService } from '@monaco/platform/commands/common/commands.js'
import { StandaloneServices } from '@monaco/editor/standalone/browser/standaloneServices.js'

const M = messages({
  // The markup of static/editor.html, which carries the English text.
  close: { en: 'Close', zh: '關閉' },
  closeEsc: { en: 'Close (Esc)', zh: '關閉 (Esc)' },
  loading: { en: 'Loading…', zh: '載入中…' },
  runButton: { en: '▶ Run', zh: '▶ 執行' },
  runTitle: { en: 'Run, debug, test (F5 debugs, Ctrl+F5 runs)', zh: '執行、偵錯、測試（F5 偵錯，Ctrl+F5 執行）' },
  outlineButton: { en: '☰ Outline', zh: '☰ 大綱' },
  libraryCopy: { en: '$(copy) Copy {0}', zh: '$(copy) 複製 {0}' },
  libraryWhy: { en: '$(search) Which dependency brings it in?', zh: '$(search) 是哪個相依套件帶進來的？' },
  libraryWhyHint: { en: 'Runs {0} in a terminal', zh: '在終端機執行 {0}' },
  libraryCopied: { en: 'Copied {0}', zh: '已複製 {0}' },
  jdkButton: { en: '⚠ Needs JDK {0}', zh: '⚠ 需要 JDK {0}' },
  jdkButtonTitle: { en: 'The project compiles for Java {0}, but the newest JDK found is {1}. Click to download Eclipse Temurin {0}.', zh: '專案用 Java {0} 編譯，但找到的 JDK 最新只到 {1}。點一下下載 Eclipse Temurin {0}。' },
  jdkQuestion: { en: 'Download Eclipse Temurin {0} (about 200 MB) from adoptium.net? It is checked against its SHA-256 and kept in the plugin folder.', zh: '要從 adoptium.net 下載 Eclipse Temurin {0}（約 200 MB）嗎？下載後會比對 SHA-256，放在插件自己的資料夾。' },
  jdkYes: { en: 'Download Temurin {0}', zh: '下載 Temurin {0}' },
  jdkOwn: { en: 'I will install it myself (add it under More project JDKs)', zh: '我自己裝（裝好後加到 More project JDKs）' },
  jdkLater: { en: 'Not now', zh: '先不要' },
  trustQuestion: {
    en: 'Trust the projects in {0}? Full features import its Maven / Gradle build, which runs the build scripts, as running mvn or gradle there would.',
    zh: '信任 {0} 裡的專案嗎？完整功能會匯入它的 Maven／Gradle 建置，這會執行專案的建置腳本，跟在那裡跑 mvn 或 gradle 一樣。',
  },
  trustYes: { en: 'Trust and turn on full features', zh: '信任，啟用完整功能' },
  trustYesDetail: { en: 'Type checking, refactoring, run, debug and tests', zh: '型別檢查、重構、執行、除錯、測試' },
  trustNo: { en: 'Do not trust: lightweight mode', zh: '不信任：用輕量模式' },
  trustNoDetail: {
    en: 'Syntax-level features only; nothing from the project runs. You can change this from the status bar.',
    zh: '只有語法層級的功能，不會執行專案裡的任何東西。之後可以從狀態列改。',
  },
  trustButton: { en: '🛡 Not trusted', zh: '🛡 未信任' },
  trustButtonTitle: { en: 'This project runs in lightweight mode because it is not trusted. Click to decide.', zh: '這個專案還沒被信任，所以用輕量模式。點一下決定。' },
  trustFailed: { en: 'Could not save the trust decision: {0}', zh: '無法儲存信任設定：{0}' },
  trustRestarting: { en: 'Trusted: importing the project…', zh: '已信任：正在匯入專案…' },
  jdkOwnHint: { en: 'After installing JDK {0}, restart the language server; if it is in an unusual place, add it under Settings → Java → More project JDKs', zh: '裝好 JDK {0} 後重新啟動語言伺服器；裝在不常見的位置的話，到 設定 → Java → More project JDKs 加入' },
  outline: { en: 'Outline', zh: '大綱' },
  projectProblemsTitle: { en: 'Problems in the whole project (Shift+Alt+M)', zh: '整個專案的問題 (Shift+Alt+M)' },

  serverTitle: { en: '{0}\n\nClick: restart, clean workspace, runtime info', zh: '{0}\n\n點一下：重新啟動、清除工作資料、執行環境資訊' },
  fileProblemsTitle: { en: 'Errors / warnings in this file (Shift+Alt+M: whole project)', zh: '這個檔案的錯誤 / 警告（Shift+Alt+M：整個專案）' },
  noLanguageService: { en: 'Java (no language service)', zh: 'Java（沒有語言服務）' },
  sameNameFiles: { en: '{0} ({1} files with this name, using the first)', zh: '{0}（{1} 個同名檔，已選第一個）' },
  candidates: { en: '{0}\n\nCandidates:\n{1}', zh: '{0}\n\n候選：\n{1}' },
  connecting: { en: 'Connecting…', zh: '連線中…' },
  reconnecting: { en: 'Reconnecting…', zh: '重新連線中…' },
  projectProblems: { en: 'Project ⊗ {0}  ⚠ {1}', zh: '專案 ⊗ {0}  ⚠ {1}' },
  latency: { en: 'LSP {0}ms · avg {1}ms', zh: 'LSP {0}ms · 平均 {1}ms' },
  latencyTitle: { en: '{0} requests, slowest {1}ms ({2}), last {3}', zh: '{0} 個請求，最慢 {1}ms（{2}），最近 {3}' },
  readOnly: { en: 'Read-only · {0}', zh: '唯讀 · {0}' },
  backTo: { en: '← Back to {0}', zh: '← 返回 {0}' },
  noSource: { en: 'Source not found for this class', zh: '找不到這個類別的原始碼' },
  backFromLibrary: { en: 'Back from Library Source', zh: '從函式庫原始碼返回' },
  organizeImports: { en: 'Organize Imports', zh: '組織匯入' },
  sourceAction: { en: 'Source Action… (Generate, Override)', zh: '來源動作…（產生、覆寫）' },
})

/** Orca's bridge takes strict JSON: drop undefined fields. */
const sanitize = (value: unknown) => (value === undefined ? null : JSON.parse(JSON.stringify(value)))

declare const orca: import('orca/frame').OrcaFrameApi

;(self as any).MonacoEnvironment = {
  getWorker: () => new Worker(new URL('./editor.worker.js', import.meta.url)),
}

const host = document.getElementById('editor')!
const statusFile = document.getElementById('status-file')!
const statusServer = document.getElementById('status-server')!
const statusProblems = document.getElementById('status-problems')!
const statusProject = document.getElementById('status-project')!
const statusOutline = document.getElementById('status-outline')!
const statusLatency = document.getElementById('status-latency')!
const statusJdk = document.getElementById('status-jdk')!
const statusTrust = document.getElementById('status-trust')!

const toMonacoRange = (r: Range) => new monaco.Range(r.start.line + 1, r.start.character + 1, r.end.line + 1, r.end.character + 1)

function toLspRange(value: unknown): Range | undefined {
  const v = value as { startLineNumber?: number; startColumn?: number; endLineNumber?: number; endColumn?: number; lineNumber?: number; column?: number } | null
  if (!v) return undefined
  if (v.startLineNumber !== undefined) {
    return {
      start: { line: v.startLineNumber - 1, character: (v.startColumn ?? 1) - 1 },
      end: { line: (v.endLineNumber ?? v.startLineNumber) - 1, character: (v.endColumn ?? v.startColumn ?? 1) - 1 },
    }
  }
  if (v.lineNumber !== undefined) {
    const p = { line: v.lineNumber - 1, character: (v.column ?? 1) - 1 }
    return { start: p, end: p }
  }
  return undefined
}

function setServerStatus(status: StatusParams): void {
  if (statusServer.textContent !== status.text) console.warn(`[orca-java] status ${status.state}: ${status.text}`)
  // Errors can be long (download failures carry advice): one line here, all of it on hover.
  statusServer.textContent = status.text.split('\n')[0]
  statusServer.title = t(M.serverTitle, status.text)
  statusServer.dataset.state = status.state
}

export async function main(session: import('orca/frame').EditorSession<string>): Promise<void> {
  // The markup's own text (English in editor.html), in the person's language.
  const statusRun = document.getElementById('status-run')!
  document.getElementById('tree-close')!.title = t(M.closeEsc)
  document.getElementById('run-close')!.title = t(M.close)
  statusServer.textContent = t(M.loading)
  statusRun.textContent = t(M.runButton)
  statusRun.title = t(M.runTitle)
  statusOutline.textContent = t(M.outlineButton)
  statusOutline.title = t(M.outline)
  statusProject.title = t(M.projectProblemsTitle)

  applyTheme()
  orca.on('theme', () => applyTheme())

  let typography: Record<string, any> = {}
  try {
    typography = await orca.host.call('editor.readTypography' as any)
  } catch {}

  // Show the text at once; the language server attaches once the worker has found the file.
  let model = monaco.editor.createModel(session.value, 'java', monaco.Uri.parse('inmemory://orca-java/Untitled.java'))
  const editor = monaco.editor.create(host, {
    model,
    theme: 'orca',
    automaticLayout: true,
    readOnly: session.readOnly,
    fontFamily: typography.cssFontFamily || typography.fontFamily || undefined,
    fontSize: typography.fontSize || 13,
    fontWeight: typography.fontWeight || undefined,
    lineHeight: typography.lineHeight && typography.lineHeight < 4 ? Math.round(typography.lineHeight * (typography.fontSize || 13)) : typography.lineHeight || undefined,
    fontLigatures: !!typography.fontLigatures,
    wordWrap: typography.wordWrap === 'on' ? 'on' : 'off',
    minimap: { enabled: !!typography.minimap },
    'semanticHighlighting.enabled': true,
    // Breakpoints, the line the debugger is on, test results.
    glyphMargin: true,
    fixedOverflowWidgets: true,
    scrollBeyondLastLine: false,
    renderWhitespace: 'selection',
    inlayHints: { enabled: 'on' },
    suggest: { showStatusBar: true, preview: true },
  })
  // Monaco's quick input refuses to open unless the editor has focus (a status bar button takes it).
  const quickInput = () => {
    if (!editor.hasTextFocus()) editor.focus()
    return StandaloneServices.get(IQuickInputService)
  }
  editor.focus()

  // Orca owns the file: our edits go to its document session, outside changes come back here.
  // Editor-level events, so they follow the model swap below.
  let applyingOutside = false
  editor.onDidChangeModelContent(() => {
    if (!applyingOutside) session.change(model.getValue())
  })
  session.onReplace((value) => {
    if (value === model.getValue()) return
    applyingOutside = true
    try {
      model.pushEditOperations(editor.getSelections(), [{ range: model.getFullModelRange(), text: value }], () => null)
    } finally {
      applyingOutside = false
    }
  })
  orca.on('editor.flush', () => session.flush())

  const attach = (await orca.plugin.request('attach', { client: CLIENT_ID, text: model.getValue(), locale: language() } as any, { timeoutMs: 60_000 })) as AttachOutput
  console.warn(`[orca-java] attach ${attach.ok ? attach.relative : 'failed: ' + attach.reason}`)
  if (attach.ok) {
    // Re-home the text under its real file URI, which is what the LSP client syncs to the server.
    const placeholder = model
    const viewState = editor.saveViewState()
    model = monaco.editor.createModel(placeholder.getValue(), 'java', monaco.Uri.parse(attach.uri))
    // The project's .editorconfig, when it says how to indent (otherwise Monaco detects it from the text).
    // With spaces, the indent width is what the formatter's tab size means.
    const indent = attach.indentation ?? {}
    const tabSize = indent.insertSpaces === false ? (indent.tabSize ?? indent.indentSize) : (indent.indentSize ?? indent.tabSize)
    model.updateOptions({ ...(indent.insertSpaces !== undefined ? { insertSpaces: indent.insertSpaces } : {}), ...(tabSize ? { tabSize, indentSize: tabSize } : {}) })
    editor.setModel(model)
    if (viewState) editor.restoreViewState(viewState)
    placeholder.dispose()
  }

  const reveal = (range: Range | null) => {
    if (!range) return
    const r = toMonacoRange(range)
    editor.setSelection(new monaco.Selection(r.startLineNumber, r.startColumn, r.startLineNumber, r.startColumn))
    editor.revealRangeInCenterIfOutsideViewport(r, monaco.editor.ScrollType.Smooth)
    editor.focus()
  }

  const updateProblems = () => {
    const markers = monaco.editor.getModelMarkers({ resource: model.uri })
    const errors = markers.filter((m) => m.severity === monaco.MarkerSeverity.Error).length
    const warnings = markers.filter((m) => m.severity === monaco.MarkerSeverity.Warning).length
    statusProblems.textContent = `⊗ ${errors}  ⚠ ${warnings}`
    statusProblems.title = t(M.fileProblemsTitle)
  }
  monaco.editor.onDidChangeMarkers(updateProblems)
  updateProblems()

  if (!attach.ok) {
    statusFile.textContent = t(M.noLanguageService)
    setServerStatus({ text: attach.reason, state: 'error' })
    return
  }

  statusFile.textContent = attach.relative
  statusFile.title = attach.path
  if (attach.candidates.length > 1) {
    statusFile.textContent = t(M.sameNameFiles, attach.relative, attach.candidates.length)
    statusFile.title = t(M.candidates, attach.path, attach.candidates.join('\n'))
  }
  setServerStatus({ text: t(M.connecting), state: 'starting' })
  if (attach.trust && attach.trust !== 'trusted') {
    statusTrust.textContent = t(M.trustButton)
    statusTrust.title = t(M.trustButtonTitle)
    statusTrust.hidden = false
    statusTrust.onclick = () => void decideTrust()
    if (attach.askTrust) void decideTrust()
  }

  const transport = new OrcaBridgeTransport()
  transport.primary = model.uri.toString(true).toLowerCase()
  let reloads = 0
  // Set once the tree panel exists; problem totals can arrive before that.
  let problemsChanged: (() => void) | null = null
  let run: ReturnType<typeof createRunPanel> | null = null
  let assist: ReturnType<typeof createEditorAssist> | null = null
  let wasReady = false
  transport.onCustom = (message) => {
    if (message.method === STATUS) {
      const status = message.params as StatusParams
      setServerStatus(status)
      // Main methods and tests can be found once the project is imported.
      if (status.state === 'ready' && !wasReady) {
        run?.refresh()
        void checkJdk()
      }
      wasReady = status.state === 'ready'
    } else if (message.method === RUN) run?.onState(message.params)
    else if (message.method === RUN_OUTPUT) run?.onOutput(message.params)
    else if (message.method === BREAKPOINTS) run?.onBreakpoints(message.params)
    else if (message.method === SAVE_ACTIONS) void assist?.saveActions(message.params)
    else if (message.method === PROBLEMS) {
      const { errors = 0, warnings = 0 } = (message.params ?? {}) as { errors?: number; warnings?: number }
      statusProject.textContent = t(M.projectProblems, errors, warnings)
      statusProject.hidden = false
      problemsChanged?.()
    }
    else if (message.method === REVEAL) {
      showOwnFile()
      reveal(message.params?.range ?? null)
    }
    else if (message.method === DEBUG) runDebug(message.params as DebugParams)
    else if (message.method === APPLY_EDITS) applyEdits(message.params)
    else if (message.method === FILES_CHANGED) dropPreviews(message.params?.uris ?? [])
  }
  const sameUri = (a: string, b: monaco.Uri) => a.toLowerCase() === b.toString(true).toLowerCase()
  /** Part of a workspace edit (a rename or quick fix started in another tab) for this file. */
  const applyEdits = (params: { uri: string; edits: { range: Range; newText: string }[] }) => {
    if (!sameUri(params.uri, model.uri) || session.readOnly) return
    model.pushStackElement()
    model.pushEditOperations(editor.getSelections(), params.edits.map((e) => ({ range: toMonacoRange(e.range), text: e.newText })), () => null)
    model.pushStackElement()
  }
  const dropPreviews = (uris: string[]) => {
    for (let i = previews.length - 1; i >= 0; i--) {
      if (uris.some((u) => sameUri(u, previews[i].uri))) previews.splice(i, 1)[0].dispose()
    }
  }
  transport.onDetached = () => {
    // The worker restarted (plugin reload): start over so this tab attaches again.
    console.warn('[orca-java] detached by the worker; reloading')
    if (reloads++ === 0) {
      setServerStatus({ text: t(M.reconnecting), state: 'starting' })
      void session.flush().finally(() => location.reload())
    }
  }
  transport.onStats = () => {
    const s = transport.stats
    if (s.requests <= 5 || s.requests % 50 === 0) console.warn(`[orca-java] ${s.lastMethod} ${Math.round(s.lastMs)}ms (n=${s.requests}, avg ${Math.round(s.totalMs / s.requests)}ms, max ${Math.round(s.maxMs)}ms ${s.slowest})`)
    statusLatency.textContent = t(M.latency, Math.round(s.lastMs), Math.round(s.totalMs / s.requests))
    statusLatency.title = t(M.latencyTitle, s.requests, Math.round(s.maxMs), s.slowest, s.lastMethod)
  }
  // Monaco's client needs a model for every file a definition / references result points at
  // (to build peek previews and to open it). Fetch read-only snapshots before it sees the result.
  const NAVIGATION = new Set(['textDocument/definition', 'textDocument/declaration', 'textDocument/typeDefinition', 'textDocument/implementation', 'textDocument/references'])
  const previews: monaco.editor.ITextModel[] = []
  transport.beforeResponse = async (method, message) => {
    if (!NAVIGATION.has(method) || !message.result) return
    const results = Array.isArray(message.result) ? message.result : [message.result]
    const wanted = [...new Set(results.map((l: any) => l.uri ?? l.targetUri).filter((u: unknown): u is string => typeof u === 'string'))]
    await ensureModels(wanted)
  }
  /** Read-only models for these files and library classes, so Monaco can preview and open them. */
  async function ensureModels(wanted: string[]): Promise<void> {
    await fetchLibraries(wanted.filter((u) => u.startsWith('jdt:')))
    const missing = [...new Set(wanted)].filter((u) => u.startsWith('file:') && !monaco.editor.getModel(monaco.Uri.parse(u)))
    if (!missing.length) return
    const { files } = (await orca.plugin.request('read', { uris: missing } as any, { timeoutMs: 20_000 })) as ReadOutput
    for (const file of files) {
      const resource = monaco.Uri.parse(file.uri)
      if (monaco.editor.getModel(resource)) continue
      previews.push(monaco.editor.createModel(file.text, 'java', resource))
    }
    while (previews.length > 80) previews.shift()!.dispose()
  }

  // ---- library / JDK sources (jdt://contents/...): read-only, shown in this tab ----
  // Orca tabs need a file on disk, so a library class takes over this tab's editor until Back.
  const libraries: monaco.editor.ITextModel[] = []
  const history: { model: monaco.editor.ITextModel; view: monaco.editor.ICodeEditorViewState | null }[] = []
  const inLibrary = editor.createContextKey<boolean>('orcaJavaLibrary', false)
  const libraryBar = document.getElementById('library-bar')!
  const libraryTitle = document.getElementById('library-title')!
  const libraryOrigin = document.getElementById('library-origin')!
  const libraryBack = document.getElementById('library-back')!
  libraryBack.addEventListener('click', () => goBack())

  async function fetchLibraries(uris: string[]): Promise<void> {
    const missing = [...new Set(uris)].filter((u) => !monaco.editor.getModel(monaco.Uri.parse(u)))
    if (!missing.length) return
    const { files } = (await orca.plugin.request('classFile', { client: CLIENT_ID, uris: missing } as any, { timeoutMs: 30_000 })) as ReadOutput
    for (const file of files) {
      const resource = monaco.Uri.parse(file.uri)
      if (!monaco.editor.getModel(resource)) libraries.push(monaco.editor.createModel(file.text, 'java', resource))
    }
    // Keep the most recent ones, but never one on screen or on the Back path.
    const inUse = new Set([editor.getModel(), ...history.map((h) => h.model)])
    for (let i = 0; libraries.length > 40 && i < libraries.length; ) {
      if (inUse.has(libraries[i])) i++
      else libraries.splice(i, 1)[0].dispose()
    }
  }

  /** `jdt://contents/java.base/java.lang/String.class?...` -> java.lang.String, from java.base */
  function describeLibrary(resource: monaco.Uri): { title: string; origin: string } {
    const parts = resource.path.split('/').filter(Boolean)
    const type = (parts.pop() ?? '').replace(/\.(class|java)$/, '')
    const pkg = parts.pop() ?? ''
    return { title: pkg ? `${pkg}.${type}` : type, origin: parts.join('/') }
  }

  function showModel(target: monaco.editor.ITextModel, view: monaco.editor.ICodeEditorViewState | null): void {
    editor.setModel(target)
    if (view) editor.restoreViewState(view)
    const library = target !== model
    editor.updateOptions({ readOnly: library || session.readOnly })
    inLibrary.set(library)
    libraryBar.hidden = !library
    if (library) {
      const { title, origin } = describeLibrary(target.uri)
      libraryTitle.textContent = t(M.readOnly, title)
      libraryOrigin.textContent = origin
      libraryBack.textContent = t(M.backTo, history.length > 1 ? describeLibrary(history[history.length - 1].model.uri).title : attach.ok ? attach.relative.split(/[\\/]/).pop() : '')
    }
  }

  /** `name`: a symbol to look for when the location has no position (types inside .class files). */
  async function showLibrary(resource: monaco.Uri, selection: unknown, name?: string): Promise<void> {
    let target = monaco.editor.getModel(resource)
    if (!target) {
      await fetchLibraries([resource.toString()])
      target = monaco.editor.getModel(resource)
    }
    if (!target) return setServerStatus({ text: t(M.noSource), state: 'error' })
    if (editor.getModel() !== target) history.push({ model: editor.getModel()!, view: editor.saveViewState() })
    showModel(target, null)
    let range = toLspRange(selection)
    const nowhere = !range || (range.start.line === 0 && range.start.character === 0 && range.end.line === 0 && range.end.character === 0)
    if (nowhere && name) range = findDeclaration(target, name) ?? range
    if (range) reveal(range)
  }

  function findDeclaration(target: monaco.editor.ITextModel, name: string): Range | undefined {
    const id = name.replace(/[^\w$]/g, '')
    if (!id) return undefined
    const word = String.raw`\b` + id.replace(/\$/g, String.raw`\$`) + String.raw`\b`
    const patterns = [String.raw`\b(class|interface|enum|record)\s+` + word, word + String.raw`\s*\(`, word]
    for (const pattern of patterns) {
      const match = target.findMatches(pattern, false, true, true, null, false)[0]
      if (!match) continue
      const at = target.findMatches(word, match.range, true, true, null, false)[0]?.range ?? match.range
      return { start: { line: at.startLineNumber - 1, character: at.startColumn - 1 }, end: { line: at.endLineNumber - 1, character: at.endColumn - 1 } }
    }
    return undefined
  }

  function goBack(): void {
    const previous = history.pop()
    if (previous) showModel(previous.model, previous.view)
    editor.focus()
  }

  /** Back to this tab's own file (navigation into it, or the worker revealing a position). */
  function showOwnFile(): void {
    if (editor.getModel() === model) return
    const first = history[0]
    history.length = 0
    showModel(model, first?.model === model ? first.view : null)
  }

  editor.addAction({
    id: 'orca-java.back',
    label: t(M.backFromLibrary),
    keybindings: [monaco.KeyMod.Alt | monaco.KeyCode.LeftArrow],
    precondition: 'orcaJavaLibrary',
    run: () => goBack(),
  })

  async function javaRequest(method: string, params: unknown): Promise<any> {
    return ((await orca.plugin.request('javaRequest', { client: CLIENT_ID, method, params: sanitize(params) } as any, { timeoutMs: 60_000 })) as { result: any }).result
  }

  /** Workspace-relative path of a file URI, with forward slashes. */
  const relative = (uri: string) => {
    const file = decodeURIComponent(uri).replace(/^file:\/+/, '').replace(/\\/g, '/')
    const root = attach.root.replace(/\\/g, '/')
    return file.toLowerCase().startsWith(root.toLowerCase() + '/') ? file.slice(root.length + 1) : file
  }
  /** Path of a file URI relative to the Orca workspace, where agents work (the project can be deeper). */
  const workspaceRelative = (uri: string) => {
    const file = decodeURIComponent(uri).replace(/^file:\/+/, '').replace(/\\/g, '/')
    const base = attach.path.slice(0, attach.path.length - attach.relative.length).replace(/\\/g, '/').replace(/\/$/, '')
    return base && file.toLowerCase().startsWith(base.toLowerCase() + '/') ? file.slice(base.length + 1) : file
  }

  registerJavaCommands({
    editor,
    model: () => model,
    request: javaRequest,
    requestEdit: async (method, params, editField) =>
      (await orca.plugin.request('javaEdit', { client: CLIENT_ID, method, params: sanitize(params), ...(editField ? { editField } : {}) } as any, { timeoutMs: 60_000 })) as any,
    notify: (text, error) => setServerStatus({ text, state: error ? 'error' : 'ready' }),
    relative,
    showLocations: async (uri, position, locations) => {
      await ensureModels(locations.map((l) => l.uri))
      const known = locations.filter((l) => monaco.editor.getModel(monaco.Uri.parse(l.uri)))
      await StandaloneServices.get(ICommandService).executeCommand(
        'editor.action.showReferences',
        monaco.Uri.parse(uri),
        new monaco.Position(position.line + 1, position.character + 1),
        known.map((l) => ({ uri: monaco.Uri.parse(l.uri), range: toMonacoRange(l.range) })),
      )
    },
  })
  registerServerMenu(
    editor,
    {
      restart: async (clean) => (await orca.plugin.request('restart', { client: CLIENT_ID, clean } as any, { timeoutMs: 60_000 })) as { ok: boolean; reason?: string },
      reload: async () => (await orca.plugin.request('reloadProjects', { client: CLIENT_ID } as any, { timeoutMs: 70_000 })) as { ok: boolean; reason?: string; count?: number },
      info: async () => ((await orca.plugin.request('runtimeInfo', { client: CLIENT_ID } as any, { timeoutMs: 20_000 })) as { lines: string[] }).lines,
      status: (text, error) => setServerStatus({ text, state: error ? 'error' : 'starting' }),
      trust: () => decideTrust(),
    },
    statusServer,
  )
  // Client commands JDT LS puts on code actions run here instead of being dropped.
  new monaco.lsp.MonacoLspClient(transport as any, { allowedLocalCommands: JAVA_CLIENT_COMMANDS })

  // Monaco's client registers its code action provider without `providedCodeActionKinds`, which
  // leaves the built-in Organize Imports (Shift+Alt+O) and Source Action disabled. Bind our own.
  editor.addAction({
    id: 'orca-java.organizeImports',
    label: t(M.organizeImports),
    keybindings: [monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyO],
    contextMenuGroupId: '1_modification',
    run: (ed) => ed.trigger('orca-java', 'editor.action.codeAction', { kind: 'source.organizeImports', apply: 'ifSingle' }),
  })
  editor.addAction({
    id: 'orca-java.sourceAction',
    label: t(M.sourceAction),
    // Alt+Insert, the usual Generate key.
    keybindings: [monaco.KeyMod.Alt | monaco.KeyCode.Insert],
    contextMenuGroupId: '1_modification',
    run: (ed) => ed.trigger('orca-java', 'editor.action.codeAction', { kind: 'source', apply: 'never' }),
  })

  // Go to definition / implementation / references targets in other files open as Orca tabs.
  // Returns false for the own file while it is on screen: Monaco moves the cursor itself.
  // `panel`: state of the tree panel, handed to the tab that opens (Orca may replace this one).
  function openLocation(resource: monaco.Uri, selectionOrPosition: unknown, panel?: PanelState): boolean {
    if (resource.scheme === 'jdt') {
      void showLibrary(resource, selectionOrPosition).catch((error) => setServerStatus({ text: String(error?.message ?? error), state: 'error' }))
      return true
    }
    if (resource.toString().toLowerCase() === model.uri.toString().toLowerCase()) {
      if (editor.getModel() === model) return false
      showOwnFile()
      const range = toLspRange(selectionOrPosition)
      if (range) reveal(range)
      return true
    }
    console.warn(`[orca-java] open ${resource.toString()}`)
    void (orca.plugin.request('open', { client: CLIENT_ID, uri: resource.toString(), range: toLspRange(selectionOrPosition) ?? null, ...(panel ? { panel: sanitize(panel) } : {}) } as any) as Promise<OpenOutput>)
      .then((result) => {
        if (!result.ok && result.reason) setServerStatus({ text: result.reason, state: 'error' })
      })
      .catch((error) => setServerStatus({ text: String(error?.message ?? error), state: 'error' }))
    return true
  }
  monaco.editor.registerEditorOpener({
    openCodeEditor: (_source, resource, selectionOrPosition) => openLocation(resource, selectionOrPosition),
  })

  /** Opens a location from our own pickers and views (symbol search, tree panel). */
  const goTo = (uri: string, range: Range | null, name?: string, panel?: PanelState) => {
    const resource = monaco.Uri.parse(uri)
    const at = range ? toMonacoRange(range) : undefined
    if (resource.scheme === 'jdt') {
      void showLibrary(resource, at, name).catch((error) => setServerStatus({ text: String(error?.message ?? error), state: 'error' }))
    } else if (!openLocation(resource, at, panel)) reveal(range)
  }
  registerWorkspaceSymbols(editor, { request: javaRequest, open: goTo, root: attach.root })
  const symbols = createSymbolSource(editor, javaRequest)
  const breadcrumbs = createBreadcrumbs(editor, symbols, () => {
    const shown = editor.getModel()
    return shown && shown !== model ? describeLibrary(shown.uri).title.split('.').pop()! : attach.relative.split(/[\\/]/).pop()!
  })
  const problems = async (changedOnly = false) => (await orca.plugin.request('problems', { client: CLIENT_ID, changedOnly } as any, { timeoutMs: 30_000 })) as any
  const agentCopy = registerAgentCopy({
    editor,
    model: () => model,
    relative: workspaceRelative,
    symbols,
    problems,
    read: async (uris) => ((await orca.plugin.request('read', { uris } as any, { timeoutMs: 20_000 })) as ReadOutput).files,
    notify: (text, error) => setServerStatus({ text, state: error ? 'error' : 'ready' }),
    apiChanges: async () => (await orca.plugin.request('apiChanges', { client: CLIENT_ID } as any, { timeoutMs: 60_000 })) as ApiChangesResult,
    quick: () => quickInput(),
    open: (uri) => goTo(uri, { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }),
    agentQueryInfo: async () => (await orca.plugin.request('agentQueryInfo', { client: CLIENT_ID } as any, { timeoutMs: 10_000 })) as { enabled: boolean; command: string; script: string; usage: string },
  })
  const tree = createTreePanel({
    editor,
    request: javaRequest,
    problems,
    copyProblems: () => agentCopy.copyProjectProblems(),
    symbols,
    root: attach.root,
    open: (uri, range, state) => goTo(uri, range, undefined, state),
    notify: (text, error) => setServerStatus({ text, state: error ? 'error' : 'ready' }),
    projectTree: async () => (await orca.plugin.request('projectTree', { client: CLIENT_ID } as any, { timeoutMs: 120_000 })) as any,
    library: (library) => void libraryActions(library),
  })
  problemsChanged = () => tree.problemsChanged()
  const toggleTree = (mode: 'outline' | 'problems') => (tree.mode === mode ? tree.hide() : tree.show(mode))
  statusProject.onclick = () => toggleTree('problems')
  statusProblems.onclick = () => toggleTree('problems')
  statusOutline.onclick = () => toggleTree('outline')
  tree.onDidRender(() => {
    statusOutline.classList.toggle('active', tree.mode === 'outline')
    statusProject.classList.toggle('active', tree.mode === 'problems')
  })
  if (attach.panel) tree.restore(attach.panel as PanelState)

  /**
   * "Trust this workspace?": a project not trusted gets the syntax server only, since importing its
   * build runs its build scripts. Answering restarts the workspace's servers, and this tab reloads.
   */
  async function decideTrust(): Promise<void> {
    if (!attach.ok) return
    const picked = (await quickInput().pick(
      [
        { label: t(M.trustYes), detail: t(M.trustYesDetail), value: true },
        { label: t(M.trustNo), detail: t(M.trustNoDetail), value: false },
      ] as any,
      { placeHolder: t(M.trustQuestion, attach.trustFolder ?? attach.root), ignoreFocusLost: true } as any,
    )) as { value?: boolean } | undefined
    if (typeof picked?.value !== 'boolean') return
    try {
      const result = (await orca.plugin.request('trust', { client: CLIENT_ID, trusted: picked.value } as any, { timeoutMs: 30_000 })) as { ok: boolean; reason?: string }
      if (!result.ok) throw new Error(result.reason)
      if (picked.value) {
        statusTrust.hidden = true
        setServerStatus({ text: t(M.trustRestarting), state: 'starting' })
      }
    } catch (error) {
      setServerStatus({ text: t(M.trustFailed, String((error as Error)?.message ?? error)), state: 'error' })
    }
  }

  /** A project that needs a newer Java than any JDK found: a status bar button that offers Temurin. */
  let jdkChecked = false
  async function checkJdk(): Promise<void> {
    if (jdkChecked) return
    jdkChecked = true
    const offer = (await orca.plugin.request('jdkCheck', { client: CLIENT_ID } as any, { timeoutMs: 120_000 }).catch(() => null)) as { need: number; have: number; downloading: boolean } | null
    if (!offer || offer.downloading) return
    statusJdk.textContent = t(M.jdkButton, offer.need)
    statusJdk.title = t(M.jdkButtonTitle, offer.need, offer.have)
    statusJdk.hidden = false
    statusJdk.onclick = async () => {
      const quick = quickInput()
      const picked = (await quick.pick(
        [
          { label: t(M.jdkYes, offer.need), value: 'download' },
          { label: t(M.jdkOwn), value: 'own' },
          { label: t(M.jdkLater), value: 'later' },
        ] as any,
        { placeHolder: t(M.jdkQuestion, offer.need) },
      )) as { value?: string } | undefined
      if (picked?.value === 'own') return setServerStatus({ text: t(M.jdkOwnHint, offer.need), state: 'ready' })
      if (picked?.value !== 'download') return
      statusJdk.hidden = true
      try {
        await orca.plugin.request('jdkDownload', { client: CLIENT_ID, feature: offer.need } as any, { timeoutMs: 30_000 })
      } catch (error) {
        statusJdk.hidden = false
        setServerStatus({ text: String((error as Error)?.message ?? error), state: 'error' })
      }
    }
  }

  /** A library in the project view: its coordinates, or why the build puts it on the classpath. */
  async function libraryActions(library: Library): Promise<void> {
    const coordinates = [library.group, library.name, library.version].filter(Boolean).join(':')
    const preview = (await orca.plugin.request('libraryWhy', { client: CLIENT_ID, group: library.group, name: library.name, preview: true } as any, { timeoutMs: 10_000 }).catch(() => null)) as { command: string } | null
    const quick = quickInput()
    const picked = (await quick.pick(
      [
        { label: t(M.libraryCopy, coordinates), value: 'copy' },
        ...(preview ? [{ label: t(M.libraryWhy), description: t(M.libraryWhyHint, preview.command), value: 'why' }] : []),
      ] as any,
      { placeHolder: coordinates },
    )) as { value?: string } | undefined
    if (picked?.value === 'copy') copyForAgent(coordinates, (message, error) => setServerStatus({ text: error ? message : t(M.libraryCopied, coordinates), state: error ? 'error' : 'ready' }))
    if (picked?.value === 'why') {
      try {
        const result = (await orca.plugin.request('libraryWhy', { client: CLIENT_ID, group: library.group, name: library.name } as any, { timeoutMs: 30_000 })) as { command: string }
        setServerStatus({ text: result.command, state: 'ready' })
      } catch (error) {
        setServerStatus({ text: String((error as Error)?.message ?? error), state: 'error' })
      }
    }
  }

  run = createRunPanel({
    editor,
    model: () => model,
    call: (op, extra) => orca.plugin.request('run', sanitize({ client: CLIENT_ID, op, ...(extra ?? {}) }) as any, { timeoutMs: 330_000 }) as Promise<any>,
    open: (uri, range) => goTo(uri, range),
    notify: (text, error) => setServerStatus({ text, state: error ? 'error' : 'ready' }),
    quick: () => quickInput(),
    statusButton: statusRun,
    relative: workspaceRelative,
    copy: (text) => copyForAgent(text, (message, error) => setServerStatus({ text: message, state: error ? 'error' : 'ready' })),
  })
  void run.init().catch((error) => console.warn(`[orca-java] run state: ${error?.message ?? error}`))

  assist = createEditorAssist({
    editor,
    model: () => model,
    readOnly: session.readOnly,
    file: attach.path,
    root: attach.root,
    request: javaRequest,
    command: async (command, args) => ((await orca.plugin.request('javaCommand', sanitize({ client: CLIENT_ID, command, arguments: args }) as any, { timeoutMs: 60_000 })) as { result: any }).result,
    editCommand: async (command, args) => (await orca.plugin.request('javaCommand', sanitize({ client: CLIENT_ID, command, arguments: args }) as any, { timeoutMs: 300_000 })) as any,
    plugin: (op, input) => orca.plugin.request(op, sanitize({ client: CLIENT_ID, ...input }) as any, { timeoutMs: 20_000 }) as Promise<any>,
    quick: () => quickInput() as any,
    notify: (text, error) => setServerStatus({ text, state: error ? 'error' : 'ready' }),
    open: (uri) => void goTo(uri, null),
  })
  // A requested place (go to definition from another tab) wins over where the file was left.
  if (attach.reveal) reveal(attach.reveal)
  else await assist.restoreView()
  assist.trackView()

  /** Development: an element's markup and the styles that decide whether its parts show. */
  function describeElement(selector: string) {
    const root = document.querySelector(selector) as HTMLElement | null
    if (!root) return null
    const parts = [root, ...root.querySelectorAll<HTMLElement>('*')].slice(0, 25).map((n) => {
      const style = getComputedStyle(n)
      const box = n.getBoundingClientRect()
      return `${n.tagName.toLowerCase()}.${[...n.classList].join('.')} ${Math.round(box.width)}x${Math.round(box.height)} display:${style.display} color:${style.color} font:${style.fontSize} ${style.fontFamily.slice(0, 30)} "${(n.childElementCount ? '' : n.textContent ?? '').slice(0, 30)}"`
    })
    return { outer: root.outerHTML.slice(0, 1500), parts }
  }

  /** Development hook: move the cursor, type, run an editor command, then log what is on screen. */
  function runDebug(params: DebugParams): void {
    if (params.only && !model.uri.toString().toLowerCase().includes(params.only.toLowerCase())) return
    if (params.line) {
      editor.setPosition({ lineNumber: params.line, column: params.column ?? 1 })
      // Hovers and other widgets anchored off screen stay hidden.
      editor.revealPositionInCenterIfOutsideViewport({ lineNumber: params.line, column: params.column ?? 1 })
    }
    editor.focus()
    if (params.line && params.setLine !== undefined) {
      const range = new monaco.Range(params.line, 1, params.line, model.getLineMaxColumn(params.line))
      editor.executeEdits('debug', [{ range, text: params.setLine }])
    }
    if (params.setText !== undefined) editor.executeEdits('debug', [{ range: model.getFullModelRange(), text: params.setText }])
    if (params.select) editor.setSelection(new monaco.Selection(params.select[0], params.select[1], params.select[2], params.select[3]))
    if (params.type) editor.trigger('debug', 'type', { text: params.type })
    if (params.command) {
      const action = params.args === undefined ? editor.getAction(params.command) : null
      if (action) void action.run()
      else if (params.args !== undefined) editor.trigger(params.command === 'paste' ? 'keyboard' : 'debug', params.command, params.args) // Monaco reports a paste (onDidPaste) only from the keyboard
      else editor.trigger('debug', params.command, {})
    }
    if (params.quickType !== undefined) {
      setTimeout(() => {
        const input = document.querySelector('.quick-input-widget input') as HTMLInputElement | null
        if (!input) return console.warn('[orca-java] debug quick input not found')
        input.value = params.quickType!
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }, 300)
    }
    if (params.quickEnter) {
      setTimeout(() => {
        // What Monaco's own Enter binding (quickInput.accept) does; a synthetic keydown is not taken.
        const current = (StandaloneServices.get(IQuickInputService) as any).currentQuickInput
        if (!current?.accept) return console.warn('[orca-java] debug quick input not found')
        current.accept()
      }, 600)
    }
    if (params.quickAccept) {
      // Press Enter in the quick input each time one shows (multi-step prompts), up to quickAccept times.
      let left = params.quickAccept
      let tries = 0
      const tick = () => {
        const input = document.querySelector('.quick-input-widget input.input, .quick-input-widget input') as HTMLInputElement | null
        const visible = !!input && input.getClientRects().length > 0 && (input.closest('.quick-input-widget') as HTMLElement).style.display !== 'none'
        if (visible) {
          const items = [...document.querySelectorAll('.quick-input-widget .monaco-list-row')].map((n) => (n as HTMLElement).innerText.replace(/\s+/g, ' ').trim())
          console.warn(`[orca-java] debug quick input: ${JSON.stringify(items.slice(0, 12))}`)
          // Multi-select pickers have an OK button; single ones accept the focused row on click.
          const ok = [...document.querySelectorAll('.quick-input-widget .quick-input-action .monaco-button, .quick-input-widget .monaco-button')].find(
            (n) => (n as HTMLElement).getClientRects().length > 0,
          ) as HTMLElement | undefined
          const row = document.querySelector('.quick-input-widget .monaco-list-row.focused, .quick-input-widget .monaco-list-row') as HTMLElement | null
          if (ok) ok.click()
          else row?.click()
          left--
        }
        if (left > 0 && ++tries < 60) setTimeout(tick, visible ? 800 : 250)
      }
      setTimeout(tick, 1500)
    }
    if (params.pickAction !== undefined) {
      // Walk the open code action menu to the first item whose text contains pickAction.
      let steps = 0
      const step = () => {
        const focused = document.querySelector('.action-widget .monaco-list-row.focused') as HTMLElement | null
        if (focused?.innerText.includes(params.pickAction!)) return editor.trigger('debug', 'acceptSelectedCodeAction', {})
        if (++steps > 60) return console.warn(`[orca-java] debug action not found: ${params.pickAction}`)
        editor.trigger('debug', 'selectNextCodeAction', {})
        setTimeout(step, 50)
      }
      setTimeout(step, 1500)
    }
    if (params.click !== undefined) {
      setTimeout(() => {
        const target = [...document.querySelectorAll(params.click!)].find((n) => (n as HTMLElement).getClientRects().length > 0) as HTMLElement | undefined
        if (target) target.click()
        else console.warn(`[orca-java] debug nothing to click: ${params.click}`)
      }, 300)
    }
    if (params.run) setTimeout(() => run?.act(params.run![0], params.run![1]), 300)
    if (params.treeOpen !== undefined) setTimeout(() => tree.act(params.treeOpen!, 'open'), 300)
    if (params.treeToggle !== undefined) setTimeout(() => tree.act(params.treeToggle!, 'toggle'), 300)
    if (params.renameTo !== undefined) {
      setTimeout(() => {
        const input = document.querySelector('.rename-box input, .rename-box textarea') as HTMLInputElement | null
        if (!input) return console.warn('[orca-java] debug rename box not found')
        input.value = params.renameTo!
        input.dispatchEvent(new Event('input', { bubbles: true }))
        editor.trigger('debug', 'acceptRenameInput', {})
      }, 1200)
    }
    if (params.agentText) {
      setTimeout(() => {
        void agentCopy.texts().then(
          async (texts) => console.warn(`[orca-java] agentText ${JSON.stringify({ ...texts, run: await run?.agentTexts() })}`),
          (error) => console.warn(`[orca-java] agentText failed: ${error?.message ?? error}`),
        )
      }, params.wait ?? 1500)
    }
    if (params.report === false) return
    setTimeout(() => {
      const pick = (selector: string, max = 12) =>
        [...document.querySelectorAll(selector)]
          // Not offsetParent: overflow widgets (hover, suggest) are position: fixed.
          .filter((node) => (node as HTMLElement).getClientRects().length > 0)
          .map((node) => (node as HTMLElement).innerText.replace(/\s+/g, ' ').trim())
          .filter(Boolean)
          .slice(0, max)
      const decorations: Record<string, number> = {}
      for (const d of model.getAllDecorations()) {
        const name = (d.options as { description?: string }).description || d.options.className || d.options.inlineClassName || '?'
        decorations[name] = (decorations[name] ?? 0) + 1
      }
      const shown = editor.getModel() ?? model
      const tokenization = (model as any).tokenization
      const report = {
        cursor: String(editor.getPosition()),
        suggest: pick('.suggest-widget.visible .monaco-list-row'),
        hover: pick('.monaco-hover:not(.hidden) .hover-contents, .monaco-resizable-hover .hover-contents', 3),
        parameterHints: pick('.parameter-hints-widget.visible .signature, .parameter-hints-widget.visible .docs', 3),
        peek: pick('.peekview-widget .peekview-title, .peekview-widget .ref-tree .monaco-list-row'),
        quickInput: pick('.quick-input-widget .monaco-list-row', 15),
        actions: pick('.action-widget .action-item, .action-widget [role="option"], .context-view .monaco-list-row', 15),
        lightbulb: pick('.lightBulbWidget', 1).length > 0 || !!document.querySelector('.lightBulbWidget [class*="codicon-light"]'),
        renameBox: !!document.querySelector('.rename-box')?.getClientRects().length,
        semanticTokens: tokenization?.hasCompleteSemanticTokens?.() ?? tokenization?.hasSomeSemanticTokens?.() ?? null,
        decorations,
        markers: monaco.editor.getModelMarkers({ resource: model.uri }).map((m) => `${m.startLineNumber}: ${m.message}`),
        lines: Object.fromEntries((params.lines ?? []).map((n) => [n, n >= 1 && n <= shown.getLineCount() ? shown.getLineContent(n) : null])),
        find: params.find ? shown.findMatches(params.find, false, false, true, null, false).slice(0, 5).map((m) => `${m.range.startLineNumber}:${m.range.startColumn}`) : undefined,
        models: monaco.editor.getModels().length,
        shown: editor.getModel() === model ? 'own' : editor.getModel()?.uri.path,
        readOnly: editor.getOption(monaco.editor.EditorOption.readOnly),
        libraryBar: libraryBar.hidden ? null : libraryBar.innerText.replace(/\s+/g, ' '),
        tree: tree.mode ? { title: document.getElementById('tree-title')!.textContent, rows: tree.rows().slice(0, 30) } : null,
        breadcrumbs: breadcrumbs.text(),
        run: run?.report(),
        ...(params.html ? { html: describeElement(params.html) } : {}),
        ...(params.theme ? { theme: describeTheme() } : {}),
        statusBar: document.getElementById('status')!.innerText.replace(/\s+/g, ' '),
      }
      const widget = document.querySelector('.quick-input-widget') as HTMLElement | null
      const box = widget?.querySelector('.quick-input-box input') as HTMLInputElement | null
      const quick = widget && widget.style.display !== 'none' ? { value: box?.value ?? null, placeholder: box?.placeholder ?? null, message: (widget.querySelector('.quick-input-message') as HTMLElement | null)?.innerText ?? null } : null
      const full: Record<string, unknown> = { ...report, quick }
      // Orca cuts long log lines: `fields` keeps the report to what was asked.
      const picked = params.fields ? Object.fromEntries(params.fields.map((k) => [k, full[k]])) : full
      console.warn(`[orca-java] debug ${JSON.stringify(picked)}`)
    }, params.wait ?? 2500)
  }
}

/** Development: the theme variables Orca gave this frame, and how the context menu is painted. */
function describeTheme(): unknown {
  const vars: Record<string, string> = {}
  const computed = getComputedStyle(document.documentElement)
  const take = (style: CSSStyleDeclaration) => {
    for (let i = 0; i < style.length; i++) if (style[i].startsWith('--orca-')) vars[style[i]] = computed.getPropertyValue(style[i]).trim()
  }
  take(document.documentElement.style)
  for (const sheet of [...document.styleSheets]) {
    try {
      for (const rule of [...sheet.cssRules]) if (rule instanceof CSSStyleRule && /:root|html/.test(rule.selectorText)) take(rule.style)
    } catch {
      // A sheet from another origin.
    }
  }
  const host = document.querySelector('.shadow-root-host')
  const root: ParentNode = host?.shadowRoot ?? document
  const menu = root.querySelector('.monaco-menu-container, .monaco-menu') as HTMLElement | null
  const inner = root.querySelector('.monaco-menu') as HTMLElement | null
  const style = (node: HTMLElement | null) => (node ? { background: getComputedStyle(node).backgroundColor, color: getComputedStyle(node).color, border: getComputedStyle(node).border, shadow: getComputedStyle(node).boxShadow } : null)
  return {
    htmlClass: document.documentElement.className,
    vars,
    menu: { shadowHost: !!host, stylesInShadow: host?.shadowRoot?.querySelectorAll('style, link').length ?? null, container: style(menu), inner: style(inner), menuVar: getComputedStyle((menu ?? document.body) as HTMLElement).getPropertyValue('--vscode-menu-background') },
  }
}


