import type { OrcaWorkerApi } from 'orca/worker'
import { readFile, realpath, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { agentInstructionsText } from '../agentText'
import { DEBUG, type AttachInput, type AttachOutput, type LspMessage, type OpenInput, type OpenOutput, type Range, type ReadOutput } from '../protocol'
import { identify, inside, projectRoot, samePath } from './files'
import { detectJdks, readJdk } from './jdks'
import { DEFAULT_CLIENT_CAPABILITIES, Hub, type PollResult } from './hub'
import { dataDir, dataDirFor, forProject, launchKey, resolveBase, type BaseRuntime, type Settings } from './runtime'
import { pruneDataDirs, touchUsed, UNUSED_DAYS } from './dataDirs'
import { createHash } from 'node:crypto'
import { ensure, fetchJson, stateRoot } from './provision'
import { adoptiumPlatform, adoptiumUrl, componentFromAdoptium } from './jdkDownload'
import { javaLevel } from './projectTree'
import { buildCommand, detectBuild, moduleGoals, validGoals } from './buildTool'
import { language, languageOf, messages, setLocale, t } from '../i18n'
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { Runner, type Breakpoint, type TestItem } from './runner'
import { writeClipboard } from './clipboard'
import { createAgentWatch, type ToolEvent } from './agentWatch'
import { ViewStates } from './viewStates'
import { projectFormatOnSave, projectFormatOnSaveMode, type FormatOnSaveMode } from './javaConfig'
import { changedJavaFiles, changedLines, type LineRange } from './changedLines'
import { apiChanges, apiChangesText, type ApiChange } from './apiDiff'
import { agentDir, QueryError, startAgentQueries, USAGE, type QueryHost } from './agentQuery'
import { majorOf, readCiConfigs } from './ciConfig'
import { editorConfigProps, editorConfigWhitespace, projectIndentation } from './editorConfig'
import { frameworksOf, librariesOf, packagesIn, isTestFolder, whyGoals, type ProjectNode } from './projectTree'
import { TrustStore } from './trust'
import { LAUNCH_FILE, addToLaunchFile, asksForArgs, launchFolders, newLaunchFile, readLaunchConfigs, resolveLaunch } from './launchConfig'

const M = messages({
  restarting: { en: 'Restarting Java language server…', zh: '正在重新啟動 Java 語言伺服器…' },
  notInWorkspace: { en: '{0} is not inside any Orca workspace', zh: '{0} 不在任何 Orca 工作區內' },
  fileExists: { en: '{0} already exists', zh: '{0} 已經存在' },
  configChanged: { en: 'launch.json changed; choose the configuration again', zh: 'launch.json 已變更，請重新選擇設定' },
  launchFileOdd: { en: 'Could not find "configurations" in {0}; add it there yourself', zh: '在 {0} 裡找不到 "configurations"，請自己加上' },
  fileInvalid: { en: 'The file is too large or its content is not valid', zh: '檔案太大或內容無效' },
  noWorkspace: { en: 'No current Orca workspace found. Select a workspace on the left first', zh: '找不到目前的 Orca 工作區，請先在左側選擇工作區' },
  fileNotInWorkspace: {
    en: 'This Java file was not found in the workspace {0} (save a new, unsaved file first)',
    zh: '在工作區 {0} 找不到這個 Java 檔（未儲存的新檔案請先存檔）',
  },
  emptyFile: {
    en: 'An empty Java file: Orca does not tell the editor which file it is, so it is recognized by its package and class. Write them with the Source editor, or create files with "New Java Class…" (F1 in a Java tab)',
    zh: '空的 Java 檔：Orca 不會告訴編輯器這是哪個檔案，要靠 package 和類別名稱辨認。請先用 Source 編輯器寫上，或在 Java 分頁按 F1 用「新增 Java 類別…」建立檔案',
  },
  cannotOpen: { en: 'Cannot open {0}', zh: '無法開啟 {0}' },
  fileNotFound: { en: 'File not found: {0}', zh: '找不到檔案 {0}' },
  notAttached: { en: 'This tab is not attached', zh: '這個分頁還沒有連上 Java 語言伺服器' },
  frameworks: { en: 'Built on ({0}): {1}', zh: '使用的框架（{0}）：{1}' },
  ciConfig: { en: 'CI ({0}): JDK {1}; {2}', zh: 'CI（{0}）：JDK {1}；{2}' },
  ciJdkDiffers: {
    en: '⚠ This machine builds with JDK {0}, but CI uses {1}: a test that passes here may fail there (settings: Default project JDK, More project JDKs)',
    zh: '⚠ 這台用 JDK {0} 建置，CI 用的是 {1}：在這裡會過的測試，到 CI 可能不會過（設定：Default project JDK、More project JDKs）',
  },
  noProjects: { en: 'No Maven or Gradle project is imported', zh: '沒有匯入任何 Maven 或 Gradle 專案' },
  jdkNoPlatform: { en: 'Adoptium has no JDK for {0}', zh: 'Adoptium 沒有 {0} 的 JDK' },
  jdkLooking: { en: 'Looking up Temurin {0}…', zh: '正在查詢 Temurin {0}…' },
  jdkInstalled: { en: 'Installed {0}; the project is being rebuilt with it', zh: '已安裝 {0}，正在用它重新建置專案' },
  jdkFailed: { en: 'Could not install JDK {0}: {1}', zh: '無法安裝 JDK {0}：{1}' },
  noBuildFile: { en: 'This project has no pom.xml or Gradle build file', zh: '這個專案沒有 pom.xml 或 Gradle 建置檔' },
  invalidGoals: {
    en: "Goals can only be Maven / Gradle arguments, without ; & | < > ` $ or brackets",
    zh: '目標只能是 Maven／Gradle 的參數，不能有 ; & | < > ` $ 或括號',
  },
  restarted: { en: 'Restarted {0} Java language server(s)', zh: '已重新啟動 {0} 個 Java 語言伺服器' },
  noneRunning: { en: 'No Java language server is running', zh: '目前沒有執行中的 Java 語言伺服器' },
  noneRunningHint: {
    en: 'No Java language server is running. Agents start one when they ask about a project (it stops after 10 idle minutes). For the full Java editor, switch a .java tab to the "Java (JDT LS)" view.',
    zh: '目前沒有執行中的 Java 語言伺服器。agent 問到某個專案時會自動啟動（閒置 10 分鐘後關閉）。要用完整的 Java 編輯器，把 .java 分頁的檢視切換成「Java (JDT LS)」。',
  },
  trusted: {
    en: 'Trusted {0}: its Java projects now import their Maven / Gradle build',
    zh: '已信任 {0}：裡面的 Java 專案會匯入 Maven／Gradle 建置',
  },
  untrusted: {
    en: 'No longer trusted: {0}. Its Java language servers run in lightweight mode (nothing of the project runs)',
    zh: '已取消信任 {0}：它的 Java 語言伺服器改用輕量模式（不會執行專案裡的任何東西）',
  },
  agentQueriesOff: {
    en: 'Agents cannot ask the language server: turn on the setting "Let agents ask the language server" first',
    zh: 'agent 現在不能查語言伺服器：請先打開設定「Let agents ask the language server」',
  },
  instructionsCopied: {
    en: "Copied how agents ask the Java language server: paste it into the project's CLAUDE.md or AGENTS.md",
    zh: '已複製 agent 查 Java 語言伺服器的說明：貼進專案的 CLAUDE.md 或 AGENTS.md',
  },
  clipboardFailed: { en: 'Could not write to the clipboard; here is the text:', zh: '無法寫入剪貼簿，內容如下：' },
  barStarting: { en: 'Java · starting', zh: 'Java · 啟動中' },
  barRunning: { en: 'Java · {0} running', zh: 'Java · {0} 個執行中' },
  barIdleTip: {
    en: 'Brewhale: no Java language server is running. Agents start one when they ask about a project; it stops after 10 idle minutes. For the full Java editor, switch a .java tab to the "Java (JDT LS)" view.',
    zh: 'Brewhale：目前沒有執行中的 Java 語言伺服器。agent 問到專案時才會啟動，閒置 10 分鐘後關閉。要用完整的 Java 編輯器，把 .java 分頁的檢視切換成「Java (JDT LS)」。',
  },
  barForAgents: { en: ' (for agents, no editor tab)', zh: '（給 agent 用，沒有編輯器分頁）' },
  barTrustTip: {
    en: 'A project is not trusted yet, so its server runs in lightweight mode (no build import, fewer answers). To trust it, run "Java: Trust Current Workspace" from the command palette.',
    zh: '有專案還沒被信任，所以它的伺服器用輕量模式（不匯入建置，能回答的比較少）。要信任，從命令面板執行「Java: Trust Current Workspace」。',
  },
  notifyTitle: { en: 'Java', zh: 'Java' },
  runtimeTitle: { en: 'Java language servers', zh: 'Java 語言伺服器' },
  runtimeMore: {
    en: "Full details (JDK, Lombok, frameworks, CI): click the status bar of a Java tab → Java: Show Runtime Info",
    zh: '完整資訊（JDK、Lombok、框架、CI）：點 Java 分頁的狀態列 → Java：顯示執行環境資訊',
  },
  runtimeUntrusted: { en: ' (not trusted)', zh: '（未信任）' },
  clipboardFailedShort: {
    en: "Could not write to the clipboard: in a Java tab, run Copy Agent Instructions from its Command Palette",
    zh: '無法寫入剪貼簿：請在 Java 分頁的命令面板執行「複製給 agent 的說明」',
  },
})

const MAX_HUBS = 3
const HUB_IDLE_MS = 10 * 60_000
/** How long an agent's question waits for a server it started (the command gives up at 150 s). */
const AGENT_WAIT_MS = 90_000
const PENDING_OPEN_MS = 20_000
const MAX_TEXT = 4 * 1024 * 1024

type Workspace = { id: string; path: string }

// Module level so deactivate() can stop them. JDT LS also exits by itself when this worker
// process dies, because initialize passes our processId.
const hubs = new Map<string, Hub>()
let stopQueries: (() => void) | null = null
/** Writes the remembered view states on the way out. */
let flushViews: (() => void) | null = null

/** Orca may give several editor frames the same panel id, so each frame names itself. */
function sessionKey(input: unknown, context: { panel: { id: string } }): string {
  const client = (input as { client?: unknown } | null | undefined)?.client
  return typeof client === 'string' && client.length <= 64 ? `${context.panel.id}:${client}` : context.panel.id
}

export default function activate(orca: OrcaWorkerApi): void {
  const log = (line: string) => orca.log(line)
  const localeFile = path.join(stateRoot(), 'state', 'locale')
  try {
    setLocale(readFileSync(localeFile, 'utf8'))
  } catch {
    // First run: English until a tab says otherwise.
  }
  const panelHub = new Map<string, Hub>()
  const trust = new TrustStore(path.join(stateRoot(), 'state', 'trust.json'))
  const trusted = (root: string) => trust.get(root) === 'trusted'
  // Workspaces whose trust question a tab has already shown in this session.
  const askedTrust = new Set<string>()
  const runners = new Map<Hub, Runner>()
  const pendingOpens: { path: string; range: Range | null; at: number; panel?: unknown }[] = []
  // What every project's JDT LS shares, resolved (and downloaded) once; progress goes to every
  // hub waiting for it, including ones that start waiting halfway through a download.
  let base: Promise<BaseRuntime> | null = null
  const progressListeners = new Set<(text: string) => void>()
  let lastProgress: string | null = null
  /** Projects whose old JDT LS is still shutting down: a new one must not open its workspace yet. */
  const closing = new Map<string, Promise<void>>()

  function getBase(): Promise<BaseRuntime> {
    if (!base) {
      lastProgress = null
      const started = (async () => {
        const settings = (await orca.settings.get()) as Settings
        return resolveBase(
          settings,
          (text) => {
            lastProgress = text
            for (const listener of progressListeners) listener(text)
          },
          log,
        )
      })()
      base = started
      started.catch(() => {
        // Let the next tab try again (the network may be back, or a setting fixed).
        if (base === started) base = null
      })
    }
    return base
  }

  /** How a hub for `root` gets its launch: waits for an old server to exit, then the runtime. */
  const prepareFor = (root: string) => async (progress: (text: string) => void) => {
    const pendingClose = closing.get(root.toLowerCase())
    if (pendingClose) {
      progress(t(M.restarting))
      await pendingClose
    }
    progressListeners.add(progress)
    if (lastProgress) progress(lastProgress)
    try {
      return forProject(await getBase(), root, trusted(root))
    } finally {
      progressListeners.delete(progress)
    }
  }

  /** Stops a project's JDT LS; its tabs reattach and start a new one. `clean` also deletes its workspace. */
  async function restartHub(hub: Hub, clean: boolean): Promise<void> {
    const key = hub.root.toLowerCase()
    if (hubs.get(key) === hub) hubs.delete(key)
    for (const [panelId, owner] of panelHub) if (owner === hub) panelHub.delete(panelId)
    log(`[worker] ${clean ? 'cleaning and restarting' : 'restarting'} JDT LS for ${hub.root}`)
    const done = (async () => {
      await hub.close()
      if (!clean) return
      const dir = dataDir(await getBase(), hub.root)
      // JDT LS may hold files a moment after exiting (Windows); retry for a while.
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
      log(`[worker] deleted ${dir}`)
    })()
    closing.set(key, done)
    try {
      await done
    } finally {
      if (closing.get(key) === done) closing.delete(key)
    }
  }

  // Settings changed: resolve again; a server whose launch would differ restarts, the rest just get
  // the new java.* settings (e.g. project JDKs).
  /** Servers whose JDK needs were checked for agents' answers (readyFor). */
  const jdkChecked = new WeakSet<Hub>()
  async function reloadRuntime(): Promise<void> {
    base = null
    // The JDKs found may have changed (one was just installed): agents' JDK notes are checked again.
    for (const hub of hubs.values()) {
      jdkChecked.delete(hub)
      hub.jdkNote = null
    }
    let next: BaseRuntime
    try {
      next = await getBase()
    } catch (error) {
      log(`[worker] settings: ${(error as Error).message}`)
      return
    }
    for (const hub of [...hubs.values()]) {
      if (!hub.alive || !hub.launch) continue
      const runtime = forProject(next, hub.root, trusted(hub.root))
      if (launchKey(runtime, hub.root) !== hub.launch) void restartHub(hub, false)
      else hub.updateSettings(runtime)
    }
  }
  // A display language chosen in the settings wins over the last tab's: the status bar speaks
  // before any Java tab opens (and may never see one).
  async function applyLanguageSetting(): Promise<void> {
    const chosen = ((await orca.settings.get()) as Settings).language
    if (chosen === 'en' || chosen === 'zh-TW') setLocale(chosen)
    scheduleStatusBar()
  }
  void applyLanguageSetting()
  orca.settings.onDidChange(() => {
    void applyLanguageSetting()
    void reloadRuntime()
    void scheduleAgentQueries()
  })

  // Real paths, as files are: a workspace opened through a link (macOS /var, a symlink, a Windows
  // junction or short name) must still hold the files in it.
  async function workspaces(): Promise<Workspace[]> {
    const { workspaces } = await orca.host.call('workspace.list', {})
    const local = workspaces.filter((w) => !w.hostId || w.hostId === 'local')
    return Promise.all(local.map(async (w) => ({ id: w.id, path: await realpath(w.path).catch(() => w.path) })))
  }

  async function focusedWorkspace(): Promise<Workspace | null> {
    const context = await orca.host.call('workspace.readContext', {})
    if (!context?.workspaceId) return null
    return (await workspaces()).find((w) => w.id === context.workspaceId) ?? null
  }

  function hubFor(root: string): Hub {
    const key = root.toLowerCase()
    const existing = hubs.get(key)
    if (existing?.alive) return existing
    if (hubs.size >= MAX_HUBS) {
      const idle = [...hubs.entries()].filter(([, hub]) => hub.panelCount === 0).sort((a, b) => a[1].idleSince - b[1].idleSince)[0]
      if (idle) {
        idle[1].dispose()
        hubs.delete(idle[0])
      }
    }
    const hub = new Hub(root, prepareFor(root), log)
    hub.onSourcesChanged = () => runners.get(hub)?.sourcesChanged()
    hub.onOpenFile = (file) => {
      void openInOrca(file, null).catch((error) => log(`[worker] cannot open ${file}: ${error?.message ?? error}`))
    }
    hub.onProjectSettings = () => {
      void getBase().then(
        (current) => {
          if (!hub.alive || !hub.launch) return
          log(`[worker] .vscode/settings.json changed in ${root}`)
          hub.updateSettings(forProject(current, root, trusted(root)))
        },
        () => {},
      )
    }
    hub.onDispose = () => {
      runners.get(hub)?.dispose()
      runners.delete(hub)
      scheduleStatusBar()
    }
    hub.onDead = () => {
      if (hubs.get(key) === hub) hubs.delete(key)
      scheduleStatusBar()
    }
    hub.onClientCapabilities = rememberCapabilities
    hub.onCapabilitiesDiffer = () => void restartHub(hub, false)
    hub.onStatus = scheduleStatusBar
    hubs.set(key, hub)
    scheduleStatusBar()
    return hub
  }

  // Servers agents start (no tab) say they support what the editor's client does, remembered from the
  // last tab; it lives next to the agents' command, so a test run keeps it in its own folder.
  const capabilitiesFile = () => path.join(agentDir(stateRoot()), 'client-capabilities.json')
  let rememberedCapabilities: string | null = null
  function rememberCapabilities(capabilities: unknown): void {
    const text = JSON.stringify(capabilities ?? {})
    if (text === rememberedCapabilities && existsSync(capabilitiesFile())) return
    rememberedCapabilities = text
    try {
      mkdirSync(path.dirname(capabilitiesFile()), { recursive: true })
      writeFileSync(capabilitiesFile(), text)
    } catch (error) {
      log(`[worker] cannot keep the editor's capabilities: ${(error as Error).message}`)
    }
  }
  function agentCapabilities(): unknown {
    try {
      return JSON.parse(readFileSync(capabilitiesFile(), 'utf8'))
    } catch {
      return DEFAULT_CLIENT_CAPABILITIES
    }
  }

  /** Waits for `hub` to finish starting, for an agent's question; a QueryError says why it cannot answer yet. */
  async function readyFor(hub: Hub): Promise<Hub> {
    hub.idleSince = Date.now()
    if (await hub.whenReady(AGENT_WAIT_MS)) {
      // Once per server: a project that needs a newer JDK than this machine has only shows the
      // person a status bar offer; tell agents too, or they only see version errors.
      if (!jdkChecked.has(hub)) {
        jdkChecked.add(hub)
        const need = await jdkNeed(hub).catch(() => null)
        hub.jdkNote = need
          ? `Note: this project needs JDK ${need.need}, but the newest JDK found for it on this machine is ${need.have}, so expect errors about the Java version. The person can install one from the Java editor's status bar (or set the project JDK settings).`
          : null
      }
      return hub
    }
    if (!hub.alive) throw new QueryError(`The Java language server for ${hub.root} stopped: ${hub.statusText}`)
    throw new QueryError(`The Java language server for ${hub.root} is still starting (${hub.statusText}). Ask again in a minute.`)
  }

  /** The project `fileOrDir` is in (its outermost build folder), or null outside every Orca workspace. */
  async function projectOf(fileOrDir: string): Promise<string | null> {
    const real = await realpath(fileOrDir).catch(() => fileOrDir)
    const workspace = (await workspaces()).filter((w) => samePath(w.path, real) || inside(w.path, real)).sort((a, b) => b.path.length - a.path.length)[0]
    if (!workspace) return null
    const isDir = await stat(real).then(
      (s) => s.isDirectory(),
      () => false,
    )
    // projectRoot starts at the file's folder: a folder stands for a file inside it.
    return projectRoot(isDir ? path.join(real, '_') : real, workspace.path)
  }

  /** A server for an agent's question about `root`: the running one, or one started for it without a tab. */
  function agentHub(root: string): Promise<Hub> {
    const hub = hubFor(root)
    if (!hub.started) {
      log(`[worker] an agent asked about ${root}: starting its language server`)
      hub.startForAgents(agentCapabilities())
    }
    return readyFor(hub)
  }

  /**
   * Orca shows nothing a palette command returns, so its outcome is also a notification
   * (notifications:show; Orca puts the plugin's id before the title). Returns `body`.
   */
  async function tell(title: string, body: string): Promise<string> {
    try {
      await orca.host.call('notifications.show', { title, body })
    } catch {
      // An Orca without notifications, or one that has not granted them: the result still returns.
    }
    return body
  }

  // The status bar item (contributes.statusBarItems) shows what runs; having one also keeps this
  // worker running while the plugin is enabled, so agents can ask without a Java tab open.
  let statusBarTimer: ReturnType<typeof setTimeout> | null = null
  function scheduleStatusBar(): void {
    statusBarTimer ??= setTimeout(() => {
      statusBarTimer = null
      void updateStatusBar()
    }, 300)
  }
  async function updateStatusBar(): Promise<void> {
    const live = [...hubs.values()].filter((h) => h.alive)
    const untrusted = live.some((h) => h.untrusted)
    const text = !live.length ? 'Java' : live.some((h) => !h.ready) ? t(M.barStarting) : t(M.barRunning, live.length)
    const servers = live.map((h) => `${h.root}: ${h.statusText}${h.panelCount ? '' : t(M.barForAgents)}`).join('\n')
    const tooltip = [live.length ? servers : t(M.barIdleTip), untrusted ? t(M.barTrustTip) : ''].filter(Boolean).join('\n\n')
    try {
      await orca.host.call('statusBar.update', { id: 'java', text, tooltip, tone: untrusted ? 'warning' : 'neutral' })
    } catch {
      // Not the desktop app, or an Orca without status bar items: nothing to show.
    }
  }
  scheduleStatusBar()

  // Shut down language servers nobody has looked at for a while (each one holds ~1 GB).
  const sweep = setInterval(() => {
    for (const [key, hub] of hubs) {
      if (hub.panelCount === 0 && Date.now() - hub.idleSince > HUB_IDLE_MS) {
        log(`[worker] stopping idle JDT LS for ${hub.root}`)
        hub.dispose()
        hubs.delete(key)
      }
    }
  }, 60_000)
  sweep.unref?.()

  // Delete the JDT LS workspaces of projects that are gone (a removed worktree) or long unused.
  const pruneData = async () => {
    try {
      const dataRoot = path.join(stateRoot(), 'data')
      const inUse = (dir: string) => {
        const roots = [...[...hubs.values()].map((hub) => hub.root), ...closing.keys()]
        return roots.some((root) => [true, false].some((light) => dataDirFor(dataRoot, root, light).toLowerCase() === dir.toLowerCase()))
      }
      for (const hub of hubs.values()) {
        for (const light of [true, false]) await touchUsed(dataDirFor(dataRoot, hub.root, light), hub.root).catch(() => {})
      }
      const deleted = await pruneDataDirs(dataRoot, inUse, log)
      if (deleted.length) log(`[worker] deleted ${deleted.length} JDT LS workspace(s) of projects that are gone or unused for ${UNUSED_DAYS} days`)
    } catch (error) {
      log(`[worker] cleaning JDT LS workspaces failed: ${(error as Error)?.message ?? error}`)
    }
  }
  const pruneFirst = setTimeout(() => void pruneData(), 30_000)
  pruneFirst.unref?.()
  const pruneDaily = setInterval(() => void pruneData(), 24 * 60 * 60_000)
  pruneDaily.unref?.()

  /** Opens `file` in an Orca tab; the tab that attaches to it next moves its cursor to `range`. */
  async function openInOrca(file: string, range: Range | null, panel?: unknown): Promise<OpenOutput> {
    const workspace = (await workspaces()).filter((w) => inside(w.path, file)).sort((a, b) => b.path.length - a.path.length)[0]
    if (!workspace) return { ok: false, reason: t(M.notInWorkspace, file) }
    pendingOpens.push({ path: file, range, at: Date.now(), ...(panel !== undefined ? { panel } : {}) })
    // editor.open takes a path relative to the workspace root.
    await orca.host.call('editor.open', { workspaceId: workspace.id, path: path.relative(workspace.path, file).split(path.sep).join('/') })
    return { ok: true }
  }

  /** A file this worker just opened by navigation, if `text` is that file. */
  async function fromPendingOpen(text: string): Promise<{ path: string; range: Range | null; panel?: unknown } | null> {
    const now = Date.now()
    while (pendingOpens.length && now - pendingOpens[0].at > PENDING_OPEN_MS) pendingOpens.shift()
    const wanted = text.replace(/\r\n/g, '\n')
    for (let i = pendingOpens.length - 1; i >= 0; i--) {
      const candidate = pendingOpens[i]
      const content = await readFile(candidate.path, 'utf8').catch(() => null)
      if (content !== null && content.replace(/\r\n/g, '\n') === wanted) {
        pendingOpens.splice(i, 1)
        return candidate
      }
    }
    return null
  }

  orca.panels.handle('attach', async (input, context): Promise<AttachOutput> => {
    const { text, path: chosen } = (input ?? {}) as AttachInput
    // Every tab of one Orca speaks the same language, so the worker's is whatever the last one said.
    const locale = (input as { locale?: unknown } | null)?.locale
    if (typeof locale === 'string' && languageOf(locale) !== language()) {
      setLocale(locale)
      // Remembered, so what the worker says before a tab attaches next time is in the right language.
      try {
        mkdirSync(path.dirname(localeFile), { recursive: true })
        writeFileSync(localeFile, language())
      } catch {
        // Only a convenience.
      }
    }
    if (typeof text !== 'string' || text.length > MAX_TEXT) return { ok: false, reason: t(M.fileInvalid) }
    const panelId = sessionKey(input, context)
    panelHub.get(panelId)?.detach(panelId)
    panelHub.delete(panelId)

    let file: string | null = null
    let reveal: Range | null = null
    let panel: unknown
    let candidates: string[] = []
    let workspace: Workspace | null = null
    const all = await workspaces()

    if (chosen) {
      file = await realpath(chosen)
    } else {
      const opened = await fromPendingOpen(text)
      if (opened) {
        file = opened.path
        reveal = opened.range
        panel = opened.panel
      }
    }
    if (!file) {
      workspace = await focusedWorkspace()
      if (!workspace) return { ok: false, reason: t(M.noWorkspace) }
      candidates = await identify(workspace.path, text)
      if (!candidates.length) return { ok: false, reason: text.trim() ? t(M.fileNotInWorkspace, workspace.path) : t(M.emptyFile) }
      file = candidates[0]
    }
    workspace ??= all.filter((w) => samePath(w.path, file!) || inside(w.path, file!)).sort((a, b) => b.path.length - a.path.length)[0] ?? null
    if (!workspace) return { ok: false, reason: t(M.notInWorkspace, file) }

    const root = projectRoot(file, workspace.path)
    const hub = hubFor(root)
    const uri = pathToFileURL(file).href
    hub.attach(panelId, uri)
    panelHub.set(panelId, hub)
    log(`[worker] ${panelId} -> ${file} (project ${root})`)
    // The question is asked once per workspace and session; the status bar keeps offering it.
    const trustState = trust.get(root)
    const trustKey = path.resolve(workspace.path).toLowerCase()
    const askTrust = trustState === 'unknown' && !askedTrust.has(trustKey)
    if (askTrust) askedTrust.add(trustKey)
    return {
      ok: true,
      uri,
      path: file,
      relative: path.relative(workspace.path, file),
      root,
      trust: trustState,
      askTrust,
      trustFolder: workspace.path,
      reveal,
      candidates: candidates.map((c) => path.relative(workspace!.path, c)),
      ...(panel !== undefined ? { panel } : {}),
      indentation: (() => {
        try {
          return projectIndentation(file, workspace.path)
        } catch {
          return {}
        }
      })(),
    }
  })

  orca.panels.handle('lsp', (input, context) => {
    const messages = (input as { messages?: LspMessage[] } | undefined)?.messages
    if (!Array.isArray(messages)) return { ok: false }
    const key = sessionKey(input, context)
    const hub = panelHub.get(key)
    return { ok: !!hub && hub.fromClient(key, messages) }
  })

  orca.panels.handle('poll', (input, context): Promise<PollResult> | PollResult => {
    const key = sessionKey(input, context)
    const hub = panelHub.get(key)
    if (!hub || !hub.has(key)) return { messages: [], detached: true }
    return hub.poll(key, context.signal)
  })

  orca.panels.handle('open', async (input, context): Promise<OpenOutput> => {
    const { uri, range, panel } = (input ?? {}) as OpenInput
    if (typeof uri !== 'string') return { ok: false, reason: 'invalid uri' }
    // jdt:// library sources are shown inside the asking tab; only files get their own tab.
    if (!uri.startsWith('file:')) return { ok: false, reason: t(M.cannotOpen, uri) }
    const file = await realpath(fileURLToPath(uri)).catch(() => null)
    if (!file) return { ok: false, reason: t(M.fileNotFound, uri) }
    const hub = panelHub.get(sessionKey(input, context))
    hub?.remember(pathToFileURL(file).href)
    // If a tab already shows the file, Orca just focuses it: tell that tab where to go. That tab
    // may also be gone already (a preview tab replaced by this one), so a frame that attaches to
    // the file soon after picks the position up from pendingOpens as well.
    const revealed = hub?.reveal(pathToFileURL(file).href, range ?? null) ?? 0
    log(`[worker] open ${file} line ${(range?.start.line ?? 0) + 1}${revealed ? ` (revealed in ${revealed} tab)` : ''}`)
    // The tree panel's state rides along, but only within reason (it is plain JSON from the tab).
    const carried = panel !== undefined && JSON.stringify(panel).length <= 1024 * 1024 ? panel : undefined
    return openInOrca(file, range ?? null, carried)
  })

  // "Copy for agent" when the frame may not write the clipboard itself.
  orca.panels.handle('clipboard', async (input) => {
    const text = (input as { text?: unknown } | undefined)?.text
    if (typeof text !== 'string' || text.length > 4 * 1024 * 1024) return { ok: false }
    return { ok: await writeClipboard(text) }
  })

  // Read-only snapshots of definition / reference targets, for Monaco's peek and preview widgets.
  orca.panels.handle('read', async (input): Promise<ReadOutput> => {
    const uris = ((input as { uris?: unknown } | undefined)?.uris ?? []) as unknown[]
    const roots = (await workspaces()).map((w) => w.path)
    const files: ReadOutput['files'] = []
    let total = 0
    for (const uri of uris.slice(0, 50)) {
      if (typeof uri !== 'string' || !uri.startsWith('file:')) continue
      const file = await realpath(fileURLToPath(uri)).catch(() => null)
      if (!file || !roots.some((root) => inside(root, file))) continue
      const text = await readFile(file, 'utf8').catch(() => null)
      if (text === null || (total += text.length) > 8 * 1024 * 1024) continue
      files.push({ uri, text })
    }
    return { files }
  })

  // JDT LS's client commands run in the tab (src/editor/javaCommands.ts) and talk to JDT LS here.
  // Symbol search and the tree panel also come through here: read-only requests Monaco's client lacks.
  const QUERIES = new Set([
    'workspace/symbol',
    'textDocument/documentSymbol',
    'textDocument/prepareCallHierarchy',
    'callHierarchy/incomingCalls',
    'callHierarchy/outgoingCalls',
    'textDocument/prepareTypeHierarchy',
    'typeHierarchy/supertypes',
    'typeHierarchy/subtypes',
    // Save actions: the organize-imports / clean-up edits JDT LS makes on save.
    'textDocument/willSaveWaitUntil',
    // Format on save, changed lines only (formatOnSaveMode): formatting edits, applied by the tab.
    'textDocument/rangeFormatting',
  ])
  const javaMethod = (method: unknown): method is string => typeof method === 'string' && method.startsWith('java/')
  orca.panels.handle('javaRequest', async (input, context) => {
    const { method, params } = (input ?? {}) as { method?: unknown; params?: unknown }
    if (!javaMethod(method) && !QUERIES.has(method as string)) throw new Error(`${String(method)} is not allowed`)
    const hub = panelHub.get(sessionKey(input, context))
    if (!hub) throw new Error(t(M.notAttached))
    return { result: (await hub.query(method as string, params ?? null, 60_000)) ?? null }
  })
  orca.panels.handle('javaEdit', async (input, context) => {
    const { method, params, editField } = (input ?? {}) as { method?: unknown; params?: unknown; editField?: unknown }
    if (!javaMethod(method)) throw new Error('not a java/ request')
    const key = sessionKey(input, context)
    const hub = panelHub.get(key)
    if (!hub) throw new Error(t(M.notAttached))
    return hub.requestEdit(key, method, params ?? null, typeof editField === 'string' ? editField : undefined)
  })

  /** Run / debug / test for a project; made on first use. */
  function runnerFor(hub: Hub): Runner {
    let runner = runners.get(hub)
    if (!runner) {
      const id = createHash('sha256').update(hub.root.toLowerCase()).digest('hex').slice(0, 16)
      runner = new Runner({
        root: hub.root,
        exec: (command, args, timeoutMs = 60_000) => hub.request('workspace/executeCommand', { command, arguments: args }, timeoutMs),
        request: (method, params, timeoutMs = 60_000) => hub.request(method, params, timeoutMs),
        tabUri: (uri) => hub.tabUri(uri),
        serverUri: (uri) => hub.serverUri(uri),
        publish: (method, params) => void hub.broadcast({ jsonrpc: '2.0', method, params: structuredClone(params) }),
        hotCodeReplace: async () => {
          const value = ((await orca.settings.get()) as Settings).hotCodeReplace
          return value === 'manual' || value === 'never' ? value : 'auto'
        },
        reveal: (uri, line) => {
          const range: Range = { start: { line: line - 1, character: 0 }, end: { line: line - 1, character: 0 } }
          if (hub.reveal(uri, range)) return
          let file: string
          try {
            file = fileURLToPath(hub.serverUri(uri))
          } catch {
            return
          }
          void openInOrca(file, range).catch((error) => log(`[worker] cannot open ${file}: ${error?.message ?? error}`))
        },
        log,
        stateFile: path.join(stateRoot(), 'state', `${path.basename(hub.root).replace(/[^\w.-]/g, '_')}-${id}.json`),
        get jacocoAgent() {
          return hub.testHome ? path.join(hub.testHome, 'jacocoagent.jar') : null
        },
        get testRunnerJar() {
          return hub.testHome ? path.join(hub.testHome, 'com.microsoft.java.test.runner-jar-with-dependencies.jar') : null
        },
      })
      runners.set(hub, runner)
    }
    runner.available = hub.bundles.length > 0
    return runner
  }

  // Run, debug and test, from a tab (src/editor/runPanel.ts).
  orca.panels.handle('run', async (input, context) => {
    const key = sessionKey(input, context)
    const hub = panelHub.get(key)
    if (!hub) throw new Error(t(M.notAttached))
    const runner = runnerFor(hub)
    const own = hub.primaryOf(key) ?? ''
    const p = (input ?? {}) as Record<string, any>
    switch (p.op) {
      case 'state':
        return { ...runner.snapshot(own), uri: hub.tabUri(own) }
      case 'setBreakpoints':
        return { breakpoints: await runner.setBreakpoints(own, Array.isArray(p.breakpoints) ? (p.breakpoints as Breakpoint[]) : []) }
      case 'exceptionBreakpoints':
        await runner.setExceptionBreakpoints(Array.isArray(p.filters) ? p.filters.map(String) : [])
        return { ok: true }
      case 'mains':
        return { mains: await runner.mainClasses(p.project ? undefined : own).catch(() => []) }
      case 'launch':
        return runner.launchMain({ debug: p.debug === true, uri: own, mainClass: typeof p.mainClass === 'string' ? p.mainClass : undefined, projectName: typeof p.projectName === 'string' ? p.projectName : undefined, args: typeof p.args === 'string' ? p.args : undefined, vmArgs: typeof p.vmArgs === 'string' ? p.vmArgs : undefined, remembered: p.remembered !== false, force: p.force === true })
      // .vscode/launch.json (src/worker/launchConfig.ts)
      case 'configs': {
        const { configs, errors } = readLaunchConfigs(launchFolders(hub.root))
        return {
          configs: configs.map((c, index) => ({ index, name: c.name, request: c.request, file: path.relative(hub.root, c.file) || c.file, mainClass: c.mainClass ?? null, asksArgs: asksForArgs(c), target: c.request === 'attach' ? `${c.hostName ?? 'localhost'}:${c.port ?? 5005}` : null })),
          errors,
        }
      }
      case 'runConfig': {
        const { configs } = readLaunchConfigs(launchFolders(hub.root))
        const config = configs[Number(p.index)]
        if (!config || config.name !== p.name) throw new Error(t(M.configChanged))
        let file: string | undefined
        try {
          file = own ? fileURLToPath(hub.serverUri(own)) : undefined
        } catch {}
        const r = resolveLaunch(config, { file, askedArgs: typeof p.askedArgs === 'string' ? p.askedArgs : undefined })
        const ignored = config.ignored.length ? { ignored: config.ignored } : {}
        if (config.request === 'attach') return { ...(await runner.attach({ hostName: r.hostName, port: r.port, timeout: r.timeout, projectName: r.projectName, name: config.name })), ...ignored }
        const result = await runner.launchMain({
          debug: p.debug !== false,
          uri: own,
          mainClass: typeof p.mainClass === 'string' ? p.mainClass : r.mainClass,
          projectName: typeof p.projectName === 'string' ? p.projectName : r.projectName,
          args: r.args,
          vmArgs: r.vmArgs,
          env: r.env,
          cwd: r.cwd,
          stopOnEntry: r.stopOnEntry,
          shortenCommandLine: r.shortenCommandLine,
          encoding: r.encoding,
          name: config.name,
          force: p.force === true,
        })
        return { ...result, ...ignored }
      }
      case 'attach':
        return runner.attach({ hostName: String(p.hostName || 'localhost'), port: Number(p.port), projectName: typeof p.projectName === 'string' ? p.projectName : undefined })
      case 'runArgs':
        if (p.set) runner.setRunArgs(String(p.mainClass), { args: String(p.args ?? ''), vmArgs: String(p.vmArgs ?? '') })
        return runner.runArgsOf(String(p.mainClass))
      case 'addLaunchConfig': {
        const mainClass = String(p.mainClass ?? '')
        const projectName = String(p.projectName ?? '')
        const existing = launchFolders(hub.root).map((folder) => path.join(folder, LAUNCH_FILE)).find((f) => existsSync(f))
        const file = existing ?? path.join(hub.root, LAUNCH_FILE)
        if (existing) {
          const text = readFileSync(existing, 'utf8')
          const already = readLaunchConfigs([path.dirname(path.dirname(existing))]).configs.some((c) => c.mainClass === mainClass)
          if (!already) {
            const next = addToLaunchFile(text, mainClass, projectName)
            if (next === null) throw new Error(t(M.launchFileOdd, existing))
            writeFileSync(existing, next)
          }
        } else {
          mkdirSync(path.dirname(file), { recursive: true })
          writeFileSync(file, newLaunchFile(mainClass, projectName), { flag: 'wx' })
        }
        await openInOrca(file, null)
        return { file }
      }
      case 'tests':
        return { items: await runner.testsIn(own).catch(() => []) }
      case 'test':
        return runner.runTests({ debug: p.debug === true, items: Array.isArray(p.items) ? (p.items as TestItem[]) : [], force: p.force === true, repeat: typeof p.repeat === 'number' ? p.repeat : undefined, coverage: p.coverage === true })
      case 'coverage':
        return { lines: runner.coverageOf(String(p.uri ?? '')) }
      case 'projects':
        return { items: await runner.testProjects().catch(() => []) }
      case 'locate':
        return { location: await runner.locate(String(p.line ?? '')) }
      case 'results':
        return { nodes: runner.testResults() }
      case 'control':
        await runner.control(String(p.action))
        return { ok: true }
      case 'focus':
        runner.focus(Number(p.id))
        return { ok: true }
      case 'thread':
        await runner.selectThread(Number(p.threadId))
        return { ok: true }
      case 'frame':
        runner.selectFrame(Number(p.frameId))
        return { scopes: await runner.scopes(Number(p.frameId)) }
      case 'variables':
        return { variables: await runner.variables(Number(p.reference)) }
      case 'evaluate':
        return runner.evaluate(String(p.expression ?? ''), typeof p.context === 'string' ? p.context : 'repl', typeof p.frameId === 'number' ? p.frameId : undefined)
      case 'setVariable':
        return { value: await runner.setVariable(Number(p.reference), String(p.name), String(p.value)) }
      case 'buildInfo': {
        const info = detectBuild(hub.root)
        // CI's own commands for this build tool (src/worker/ciConfig.ts), to run the same here.
        const ci = info ? readCiConfigs(hub.root).flatMap((c) => c.commands.filter((command) => command.tool === info.tool).map((command) => ({ goals: command.goals, file: c.file }))) : []
        const unique = ci.filter((c, i) => ci.findIndex((d) => d.goals === c.goals) === i).slice(0, 10)
        return { build: info ? { tool: info.tool, wrapper: info.wrapper, goals: info.goals, modules: info.modules, ci: unique } : null }
      }
      case 'build': {
        const info = detectBuild(hub.root)
        if (!info) throw new Error(t(M.noBuildFile))
        let goals = String(p.goals ?? '')
        if (!validGoals(goals)) throw new Error(t(M.invalidGoals))
        // One module of a multi-module build (only one the build file lists).
        if (typeof p.module === 'string' && p.module) {
          if (!info.modules.includes(p.module)) throw new Error(t(M.invalidGoals))
          goals = moduleGoals(info.tool, goals, p.module)
          if (!validGoals(goals)) throw new Error(t(M.invalidGoals))
        }
        const workspace = (await workspaces()).filter((w) => inside(w.path, hub.root) || path.resolve(w.path) === path.resolve(hub.root)).sort((a, b) => b.path.length - a.path.length)[0]
        if (!workspace) throw new Error(t(M.notInWorkspace, hub.root))
        const command = buildCommand(info, goals, workspace.path)
        log(`[worker] terminal: ${command}`)
        await orca.host.call('terminal.create', { workspaceId: workspace.id, title: `${info.tool === 'maven' ? 'mvn' : 'gradle'} ${goals.trim()}`.slice(0, 60), command })
        return { command }
      }
      default:
        throw new Error(`unknown run op ${String(p.op)}`)
    }
  })

  orca.panels.handle('problems', async (input, context) => {
    const hub = panelHub.get(sessionKey(input, context))
    if (!hub) return { files: [], truncated: false }
    const all = hub.problems()
    if ((input as { changedOnly?: unknown } | undefined)?.changedOnly !== true) return all
    // Only problems on lines that differ from git's HEAD (a file git does not know yet counts whole):
    // what this round of edits brought in, not what was there before.
    const files: typeof all.files = []
    const queue = all.files.slice(0, 300)
    const work = async () => {
      for (let file = queue.shift(); file; file = queue.shift()) {
        let fsPath: string
        try {
          fsPath = fileURLToPath(hub.serverUri(file.uri))
        } catch {
          continue
        }
        const text = await hub.currentText(fsPath)
        const changed = text === null ? null : await changedLines(fsPath, text)
        const kept = changed === null ? file.diagnostics : file.diagnostics.filter((d) => changed.some((r) => d.range.start.line <= r.end && d.range.end.line >= r.start))
        if (kept.length) files.push({ uri: file.uri, diagnostics: kept })
      }
    }
    await Promise.all(Array.from({ length: 6 }, work))
    const order = new Map(all.files.map((f, i) => [f.uri, i]))
    files.sort((a, b) => order.get(a.uri)! - order.get(b.uri)!)
    return { files, truncated: all.truncated || all.files.length > 300, changedOnly: true }
  })

  // What the uncommitted changes did to the public API (src/worker/apiDiff.ts), file by file.
  async function apiChangeFiles(hub: { root: string; currentText: (file: string) => Promise<string | null> }) {
    const changed = await changedJavaFiles(hub.root)
    if (!changed) return null
    const files: { path: string; relative: string; changes: ApiChange[] }[] = []
    for (const file of changed.files) {
      const after = file.deleted ? null : await hub.currentText(file.path)
      const changes = apiChanges(file.before, after)
      if (changes.length) files.push({ path: file.path, relative: file.relative, changes })
    }
    return { files, truncated: changed.truncated }
  }
  orca.panels.handle('apiChanges', async (input, context) => {
    const hub = panelHub.get(sessionKey(input, context))
    if (!hub) throw new Error(t(M.notAttached))
    const changed = await apiChangeFiles(hub)
    if (!changed) return { git: false, files: [], truncated: false, text: '' }
    const { files, truncated } = changed
    return { git: true, files: files.map((f) => ({ ...f, uri: pathToFileURL(f.path).href })), truncated, text: apiChangesText(files) }
  })

  // Language-server answers for agents in Orca's terminals (src/worker/agentQuery.ts).
  const within = (root: string, p: string) => {
    const relative = path.relative(root, p)
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
  }
  const queryHost: QueryHost = {
    hubFor: async (fileOrDir) => {
      const live = [...hubs.values()].filter((h) => h.alive)
      const containing = live.filter((h) => within(h.root, fileOrDir)).sort((a, b) => b.root.length - a.root.length)[0]
      // From a folder above the projects (a repository root), the one project below it.
      const running = containing ?? live.filter((h) => within(fileOrDir, h.root))[0]
      if (running) return readyFor(running)
      // Nobody's server yet: start one for the project the path is in.
      const root = await projectOf(fileOrDir)
      if (root) return agentHub(root)
      // An MCP server's folder may be outside every workspace: with one project running, that one.
      const only = live.length === 1 && !fileOrDir.toLowerCase().endsWith('.java') ? live[0] : null
      return only ? readyFor(only) : null
    },
    // From a folder: the project it is in, or every running project below it (a repository root).
    hubsFor: (dir) => {
      const live = [...hubs.values()].filter((h) => h.alive)
      const containing = live.filter((h) => within(h.root, dir)).sort((a, b) => b.root.length - a.root.length)[0]
      return Promise.all((containing ? [containing] : live.filter((h) => within(dir, h.root))).map(readyFor))
    },
    roots: async () => [...new Set([...[...hubs.values()].filter((h) => h.alive).map((h) => h.root), ...(await workspaces()).map((w) => w.path)])],
    apiChanges: async (hub) => {
      const changed = await apiChangeFiles(hub)
      if (!changed) return `${hub.root} is not in a git repository`
      return apiChangesText(changed.files) + (changed.truncated ? '\n(only the first 200 changed files)' : '')
    },
  }
  let stopAgentQueries: (() => void) | null = null
  async function updateAgentQueries(): Promise<void> {
    const wanted = ((await orca.settings.get()) as Settings).agentQueries !== false
    if (wanted && !stopAgentQueries) {
      try {
        stopAgentQueries = await startAgentQueries(agentDir(stateRoot()), queryHost, log)
      } catch (error) {
        stopAgentQueries = null
        log(`[agent] cannot serve queries: ${(error as Error)?.message ?? error}`)
      }
    } else if (!wanted && stopAgentQueries) {
      stopAgentQueries()
      stopAgentQueries = null
      rmSync(path.join(agentDir(stateRoot()), 'endpoint.json'), { force: true })
    }
  }
  // One at a time: a start still under way finishes before a stop (and the other way round).
  let agentQueriesUpdate = Promise.resolve()
  const scheduleAgentQueries = () => (agentQueriesUpdate = agentQueriesUpdate.then(updateAgentQueries, updateAgentQueries))
  void scheduleAgentQueries()
  stopQueries = () => stopAgentQueries?.()
  const agentScript = () => path.join(agentDir(stateRoot()), 'orca-java.mjs')
  // On Windows agents run commands in Git Bash, PowerShell or cmd: `node "C:/…/orca-java.mjs"` works
  // in all three (Git Bash drops the backslashes of an unquoted Windows path).
  const agentCommand = () => (process.platform === 'win32' ? `node "${agentScript().split(path.sep).join('/')}"` : path.join(agentDir(stateRoot()), 'orca-java'))
  orca.panels.handle('agentQueryInfo', () => ({ enabled: !!stopAgentQueries, command: agentCommand(), script: agentScript(), usage: USAGE }))
  // The same text from Orca's command palette: agents first, so no Java tab needs to be open.
  orca.commands.register('copyAgentInstructions', async () => {
    if (!stopAgentQueries) return tell(t(M.notifyTitle), t(M.agentQueriesOff))
    const text = agentInstructionsText(agentCommand(), USAGE)
    if (await writeClipboard(text)) return tell(t(M.notifyTitle), t(M.instructionsCopied))
    await tell(t(M.notifyTitle), t(M.clipboardFailedShort))
    return `${t(M.clipboardFailed)}\n\n${text}`
  })

  // The project view (src/worker/projectTree.ts): modules, source folders, packages, libraries.
  orca.panels.handle('projectTree', async (input, context) => {
    const hub = panelHub.get(sessionKey(input, context))
    if (!hub) throw new Error(t(M.notAttached))
    const exec = (command: string, args: unknown[]) => hub.request('workspace/executeCommand', { command, arguments: args }, 60_000)
    const toPath = (uri: string) => {
      try {
        return fileURLToPath(uri)
      } catch {
        return uri
      }
    }
    const projectUris = ((await exec('java.project.getAll', []).catch(() => [])) ?? []) as string[]
    const sources = (((await exec('java.project.listSourcePaths', []).catch(() => null)) as any)?.data ?? []) as { path: string; displayPath: string; projectName: string }[]
    const budget = { files: 20_000 }
    const projects: ProjectNode[] = []
    for (const uri of projectUris) {
      const root = toPath(uri)
      // JDT LS's own placeholder for files outside any project.
      if (/jdt\.ls-java-project$/.test(root)) continue
      const settings = ((await exec('java.project.getSettings', [uri, ['org.eclipse.jdt.core.compiler.source', 'org.eclipse.jdt.ls.core.vm.location']]).catch(() => ({}))) ?? {}) as Record<string, string>
      const classpath = async (scope: string) => (((await exec('java.project.getClasspaths', [uri, JSON.stringify({ scope })]).catch(() => null)) as any)?.classpaths ?? []) as string[]
      const [runtime, test] = await Promise.all([classpath('runtime'), classpath('test')])
      const name = path.basename(root)
      projects.push({
        name,
        root,
        ...(settings['org.eclipse.jdt.core.compiler.source'] ? { javaVersion: settings['org.eclipse.jdt.core.compiler.source'] } : {}),
        ...(settings['org.eclipse.jdt.ls.core.vm.location'] ? { jdk: settings['org.eclipse.jdt.ls.core.vm.location'], ...(readJdk(settings['org.eclipse.jdt.ls.core.vm.location'])?.major ? { jdkMajor: readJdk(settings['org.eclipse.jdt.ls.core.vm.location'])!.major } : {}) } : {}),
        sourceFolders: sources
          .filter((s) => samePath(path.dirname(s.path), root) || inside(root, s.path))
          .filter((s) => projectUris.every((other) => other === uri || !inside(toPath(other), s.path) || toPath(other).length <= root.length))
          .map((s) => ({ path: s.path, uri: hub.tabUri(pathToFileURL(s.path).href), display: path.relative(root, s.path).split(path.sep).join('/') || s.displayPath, test: isTestFolder(path.relative(root, s.path)), packages: packagesIn(s.path, budget) })),
        libraries: librariesOf(runtime, test),
      })
    }
    // Modules inside others (a Maven parent and its modules) come after their parent.
    projects.sort((a, b) => a.root.localeCompare(b.root))
    return { projects, truncated: budget.files < 0, build: detectBuild(hub.root)?.tool ?? null }
  })
  orca.panels.handle('libraryWhy', async (input, context) => {
    const hub = panelHub.get(sessionKey(input, context))
    if (!hub) throw new Error(t(M.notAttached))
    const info = detectBuild(hub.root)
    if (!info) throw new Error(t(M.noBuildFile))
    const p = (input ?? {}) as { group?: unknown; name?: unknown; preview?: unknown }
    const goals = whyGoals(info.tool, { group: typeof p.group === 'string' ? p.group : undefined, name: String(p.name ?? '') })
    if (!validGoals(goals)) throw new Error(t(M.invalidGoals))
    // The menu shows the command before anything runs.
    if (p.preview === true) return { command: `${info.tool === 'maven' ? (info.wrapper ? 'mvnw' : 'mvn') : info.wrapper ? 'gradlew' : 'gradle'} ${goals}` }
    const workspace = (await workspaces()).filter((w) => inside(w.path, hub.root) || path.resolve(w.path) === path.resolve(hub.root)).sort((a, b) => b.path.length - a.path.length)[0]
    if (!workspace) throw new Error(t(M.notInWorkspace, hub.root))
    const command = buildCommand(info, goals, workspace.path)
    await orca.host.call('terminal.create', { workspaceId: workspace.id, title: goals.slice(0, 60), command })
    return { command }
  })

  // Library and JDK sources behind `jdt://contents/...` URIs, for read-only views in the tab.
  orca.panels.handle('classFile', async (input, context): Promise<ReadOutput> => {
    const uris = ((input as { uris?: unknown } | undefined)?.uris ?? []) as unknown[]
    const hub = panelHub.get(sessionKey(input, context))
    const files: ReadOutput['files'] = []
    if (!hub) return { files }
    for (const uri of uris.slice(0, 20)) {
      if (typeof uri !== 'string' || !uri.startsWith('jdt:')) continue
      const text = await hub.classFileContents(uri).catch((error) => {
        log(`[worker] classFileContents failed: ${error?.message ?? error}`)
        return null
      })
      if (text !== null) files.push({ uri, text })
    }
    return { files }
  })

  // "Java: Restart Language Server" / "Clean Java Language Server Workspace" from a tab.
  orca.panels.handle('restart', async (input, context) => {
    const hub = panelHub.get(sessionKey(input, context))
    if (!hub) return { ok: false, reason: t(M.notAttached) }
    const clean = (input as { clean?: unknown } | undefined)?.clean === true
    try {
      await restartHub(hub, clean)
      return { ok: true }
    } catch (error) {
      return { ok: false, reason: (error as Error).message }
    }
  })

  // The person's answer to "trust this workspace?" from a tab. Its projects restart: trusted ones
  // import their build, the others drop back to the syntax server.
  orca.panels.handle('trust', async (input, context) => {
    const hub = panelHub.get(sessionKey(input, context))
    if (!hub) return { ok: false, reason: t(M.notAttached) }
    const value = (input as { trusted?: unknown } | undefined)?.trusted
    if (typeof value !== 'boolean') return { ok: false, reason: 'invalid input' }
    const folder = (await workspaces()).filter((w) => samePath(w.path, hub.root) || inside(w.path, hub.root)).sort((a, b) => b.path.length - a.path.length)[0]?.path
    if (!folder) return { ok: false, reason: t(M.notInWorkspace, hub.root) }
    setTrust(folder, value)
    return { ok: true, folder }
  })

  /** Records the person's decision for a workspace folder and restarts its servers whose trust changed. */
  function setTrust(folder: string, value: boolean): void {
    const before = [...hubs.values()].filter((h) => samePath(folder, h.root) || inside(folder, h.root)).map((h) => [h, trusted(h.root)] as const)
    trust.set(folder, value)
    log(`[worker] ${value ? 'trusted' : 'not trusted'}: ${folder}`)
    for (const [h, was] of before) if (was !== trusted(h.root)) void restartHub(h, false)
  }

  // The same decision from the command palette, for the focused workspace: with agents asking and no
  // Java tab open, nothing else asks the person.
  for (const [id, value] of [
    ['trustWorkspace', true],
    ['untrustWorkspace', false],
  ] as const) {
    orca.commands.register(id, async () => {
      const workspace = await focusedWorkspace()
      if (!workspace) return tell(t(M.notifyTitle), t(M.noWorkspace))
      setTrust(workspace.path, value)
      // The notification names the folder only (Orca also sends it to paired phones); the result has the path.
      await tell(t(M.notifyTitle), t(value ? M.trusted : M.untrusted, path.basename(workspace.path) || workspace.path))
      return t(value ? M.trusted : M.untrusted, workspace.path)
    })
  }

  // A project that needs a newer Java than any JDK found: offer Temurin (jdkDownload.ts).
  orca.panels.handle('jdkCheck', async (input, context) => {
    const hub = panelHub.get(sessionKey(input, context))
    if (!hub || !adoptiumPlatform()) return null
    return jdkNeed(hub)
  })
  /** The newest Java level a project needs that no JDK found can build, with the JDK it gets now; null when all is well. */
  async function jdkNeed(hub: Hub): Promise<{ need: number; have: number; downloading: boolean } | null> {
    const exec = (command: string, args: unknown[]) => hub.request('workspace/executeCommand', { command, arguments: args }, 60_000)
    const have = new Set(((await getBase().catch(() => null))?.runtimes ?? []).map((r) => javaLevel(r.name.replace(/^JavaSE-/, ''))))
    const projects = ((await exec('java.project.getAll', []).catch(() => [])) ?? []) as string[]
    let need = 0
    let current = 0
    for (const uri of projects) {
      if (/jdt\.ls-java-project\/?$/.test(uri)) continue
      const settings = ((await exec('java.project.getSettings', [uri, ['org.eclipse.jdt.core.compiler.source', 'org.eclipse.jdt.ls.core.vm.location']]).catch(() => ({}))) ?? {}) as Record<string, string>
      const level = javaLevel(settings['org.eclipse.jdt.core.compiler.source'])
      const jdk = readJdk(settings['org.eclipse.jdt.ls.core.vm.location'] ?? '')
      // Only when nothing found could build it: a newer JDK compiles older levels too.
      if (level && jdk && level > jdk.major && ![...have].some((m) => m !== undefined && m >= level) && level > need) {
        need = level
        current = jdk.major
      }
    }
    return need ? { need, have: current, downloading: jdkDownloads.has(need) } : null
  }
  const jdkDownloads = new Set<number>()
  orca.panels.handle('jdkDownload', async (input) => {
    const feature = Number((input as { feature?: unknown } | undefined)?.feature)
    if (!Number.isInteger(feature) || feature < 8 || feature > 99) throw new Error(`Bad Java version: ${feature}`)
    const where = adoptiumPlatform()
    if (!where) throw new Error(t(M.jdkNoPlatform, `${process.platform}-${process.arch}`))
    if (jdkDownloads.has(feature)) return { started: false }
    jdkDownloads.add(feature)
    const tell = (text: string | null, error = false) => {
      for (const hub of hubs.values()) hub.notice(text, error)
    }
    void (async () => {
      try {
        tell(t(M.jdkLooking, feature))
        const component = componentFromAdoptium(await fetchJson(adoptiumUrl(feature, where)), feature)
        log(`[worker] downloading ${component.title.en} from ${component.download.url}`)
        const home = await ensure(component, (text) => tell(text))
        log(`[worker] installed ${home}`)
        await reloadRuntime()
        tell(t(M.jdkInstalled, t(component.title)))
      } catch (error) {
        log(`[worker] JDK ${feature} download: ${(error as Error).message}`)
        tell(t(M.jdkFailed, feature, (error as Error).message), true)
      } finally {
        jdkDownloads.delete(feature)
      }
    })()
    return { started: true }
  })

  // "Reload Projects": JDT LS reads pom.xml / build.gradle again (it also does so by itself when they
  // change, since java.configuration.updateBuildConfiguration is "automatic").
  orca.panels.handle('reloadProjects', async (input, context) => {
    const hub = panelHub.get(sessionKey(input, context))
    if (!hub) return { ok: false, reason: t(M.notAttached) }
    const projects = (((await hub.request('workspace/executeCommand', { command: 'java.project.getAll', arguments: [] }, 60_000).catch(() => [])) ?? []) as string[]).filter((uri) => !/jdt\.ls-java-project\/?$/.test(uri))
    if (!projects.length) return { ok: false, reason: t(M.noProjects) }
    hub.notifyServer('java/projectConfigurationsUpdate', { identifiers: projects.map((uri) => ({ uri })) })
    return { ok: true, count: projects.length }
  })

  orca.panels.handle('runtimeInfo', async (input, context) => {
    const hub = panelHub.get(sessionKey(input, context))
    if (!hub) return { lines: [] }
    return { lines: [...hub.info(), ...(await frameworkLines(hub)), ...(await ciLines(hub))] }
  })

  /** What each project is built on, from the classpath the build resolved (for "what does this project use"). */
  /** What CI runs (src/worker/ciConfig.ts), and a warning when this machine's JDK is not one of CI's. */
  async function ciLines(hub: Hub): Promise<string[]> {
    const configs = readCiConfigs(hub.root)
    if (!configs.length) return []
    const lines = configs.map((c) => t(M.ciConfig, c.file, c.java.length ? c.java.join(', ') : '?', c.commands.map((command) => `${command.tool === 'maven' ? 'mvn' : 'gradle'} ${command.goals}`).join(' · ') || '—'))
    const ciMajors = new Set(configs.flatMap((c) => c.java.map(majorOf)).filter((m): m is number => m !== null))
    if (!ciMajors.size) return lines
    const exec = (command: string, args: unknown[]) => hub.request('workspace/executeCommand', { command, arguments: args }, 30_000)
    const projects = (((await exec('java.project.getAll', []).catch(() => [])) ?? []) as string[]).filter((uri) => !/jdt\.ls-java-project\/?$/.test(uri))
    const here = new Set<number>()
    for (const uri of projects.slice(0, 20)) {
      const settings = ((await exec('java.project.getSettings', [uri, ['org.eclipse.jdt.ls.core.vm.location']]).catch(() => ({}))) ?? {}) as Record<string, string>
      const major = readJdk(settings['org.eclipse.jdt.ls.core.vm.location'] ?? '')?.major
      if (major) here.add(major)
    }
    const missing = [...here].filter((m) => !ciMajors.has(m))
    if (missing.length) lines.push(t(M.ciJdkDiffers, missing.join(', '), [...ciMajors].sort((a, b) => a - b).join(', ')))
    return lines
  }

  async function frameworkLines(hub: Hub): Promise<string[]> {
    const exec = (command: string, args: unknown[]) => hub.request('workspace/executeCommand', { command, arguments: args }, 30_000)
    const projects = (((await exec('java.project.getAll', []).catch(() => [])) ?? []) as string[]).filter((uri) => !/jdt\.ls-java-project\/?$/.test(uri))
    const lines: string[] = []
    for (const uri of projects.slice(0, 20)) {
      const classpath = async (scope: string) => (((await exec('java.project.getClasspaths', [uri, JSON.stringify({ scope })]).catch(() => null)) as any)?.classpaths ?? []) as string[]
      const [runtime, test] = await Promise.all([classpath('runtime'), classpath('test')])
      const found = frameworksOf(librariesOf(runtime, test))
      let name = uri
      try {
        name = path.basename(fileURLToPath(uri))
      } catch {}
      if (found.length) lines.push(t(M.frameworks, name, found.join(', ')))
    }
    return lines
  }

  // Orca's command palette: for every project at once (the tab's own menu has per-project ones).
  orca.commands.register('restartServers', async () => {
    const running = [...hubs.values()]
    base = null
    await Promise.all(running.map((hub) => restartHub(hub, false)))
    return tell(t(M.notifyTitle), running.length ? t(M.restarted, running.length) : t(M.noneRunning))
  })
  // Also what clicking the status bar item does. The notification has a line per project, by folder
  // name (Orca also sends it to paired phones); the full lines stay the command's result.
  orca.commands.register('runtimeInfo', async () => {
    const running = [...hubs.values()].filter((hub) => hub.alive)
    if (!running.length) return tell(t(M.runtimeTitle), t(M.noneRunningHint))
    const summary = running.map((hub) => `${path.basename(hub.root) || hub.root}: ${hub.statusText}${hub.untrusted ? t(M.runtimeUntrusted) : ''}`)
    await tell(t(M.runtimeTitle), [...summary, t(M.runtimeMore)].join('\n'))
    return running.map((hub) => hub.info().join('\n')).join('\n\n')
  })

  orca.panels.handle('debug', (input) => {
    let count = 0
    for (const hub of hubs.values()) count += hub.broadcast({ jsonrpc: '2.0', method: DEBUG, params: input ?? {} })
    return { editors: count }
  })

  // Development: what JDK detection sees in this worker's environment.
  orca.panels.handle('debugJdks', () => ({
    env: Object.fromEntries(['JAVA_HOME', 'JDK_HOME', 'ProgramFiles', 'ProgramW6432', 'LOCALAPPDATA', 'HOME', 'USERPROFILE', 'PATH'].map((k) => [k, process.env[k] ?? null])),
    jdks: detectJdks().map((j) => `${j.name} ${j.version} ${j.home}`),
  }))

  orca.panels.handle('debugExecute', (input) => {
    const { command, arguments: args } = (input ?? {}) as { command?: string; arguments?: unknown[] }
    if (typeof command !== 'string') return { ok: false }
    for (const hub of hubs.values()) hub.executeCommand(command, Array.isArray(args) ? args : [])
    return { ok: true, hubs: hubs.size }
  })

  // ---- save actions: organize imports / clean up (JDT LS's willSaveWaitUntil) and format ------
  orca.hooks.on('editor.save.before', async (event, next) => {
    if (!/\.java$/i.test(event.path)) return
    // Orca gives the path relative to the workspace (an absolute one is taken as it is).
    // Real paths throughout, as the workspaces and the language servers' roots are.
    const real = (p: string) => realpath(p).catch(() => p)
    const absolute = path.isAbsolute(event.path) ? await real(event.path) : null
    let workspace: Workspace | undefined
    try {
      workspace = saveWorkspace(await workspaces(), absolute ? { ...event, path: absolute } : event)
    } catch {
      // Without the workspace list only an absolute path can be placed.
    }
    const file = absolute ?? (workspace ? await real(path.resolve(workspace.path, event.path)) : null)
    if (!file) return
    const hub = [...hubs.values()].find((h) => inside(h.root, file))
    if (!hub) return
    const started = Date.now()
    // The project's .editorconfig: trailing whitespace and the final newline, after everything else.
    let editorConfig: Record<string, string> = {}
    try {
      editorConfig = editorConfigProps(file, workspace?.path ?? hub.root)
    } catch {
      // Only a convenience.
    }
    const text = editorConfigWhitespace((await javaSaveActions(hub, { path: file, text: event.text }, started)) ?? event.text, editorConfig)
    if (text === event.text) return
    return next({ ...event, text })
  })
  /**
   * The workspace a save is in. The event's workspaceId is not the id workspace.list gives (in Orca
   * 1.4.286 it is `<repo id>::<workspace path>`), so after the id, the path after `::`, then the
   * workspace that has the file.
   */
  function saveWorkspace(all: Workspace[], event: { workspaceId: string | null; path: string }): Workspace | undefined {
    if (path.isAbsolute(event.path)) return all.filter((w) => inside(w.path, event.path)).sort((a, b) => b.path.length - a.path.length)[0]
    const same = (a: string, b: string) => {
      const real = (p: string) => {
        try {
          return realpathSync.native(p)
        } catch {
          return p
        }
      }
      return path.resolve(real(a)).toLowerCase() === path.resolve(real(b)).toLowerCase()
    }
    const suffix = event.workspaceId?.includes('::') ? event.workspaceId.slice(event.workspaceId.indexOf('::') + 2) : null
    return (
      all.find((w) => w.id === event.workspaceId) ??
      (suffix ? all.find((w) => same(w.path, suffix)) : undefined) ??
      (suffix && path.isAbsolute(suffix) ? { id: event.workspaceId ?? '', path: suffix } : undefined) ??
      all.find((w) => existsSync(path.resolve(w.path, event.path)))
    )
  }
  /** Organize imports, clean-ups and format on save, as the settings ask; null: nothing to do. */
  async function javaSaveActions(hub: Hub, event: { path: string; text: string }, started: number): Promise<string | null> {
    const settings = (await orca.settings.get()) as Settings
    let format = projectFormatOnSave(hub.root) ?? settings.formatOnSave === true
    const cleanups = hub.javaSetting('java.cleanup.actionsOnSave')
    const organize = hub.javaSetting('java.saveActions.organizeImports') === true || (Array.isArray(cleanups) && cleanups.length > 0)
    if (!format && !organize) return null
    // Only the lines changed since git's HEAD, when asked (editor.formatOnSaveMode "modifications").
    let ranges: LineRange[] | undefined
    const mode: FormatOnSaveMode = projectFormatOnSaveMode(hub.root) ?? (settings.formatOnSaveMode === 'modifications' || settings.formatOnSaveMode === 'modificationsIfAvailable' ? settings.formatOnSaveMode : 'file')
    if (format && mode !== 'file') {
      const changed = await changedLines(event.path, event.text)
      if (changed === null) format = mode === 'modificationsIfAvailable'
      else if (!changed.length) format = false
      else ranges = changed
      if (!format && !organize) return null
    }
    // Orca allows 2 s; past that it saves as it was, and the tab keeps the changes unsaved.
    return hub.saveActions(event.path, { organize, format, ...(ranges ? { ranges } : {}) }, Math.max(500, 1700 - (Date.now() - started)))
  }
  orca.panels.handle('saveActionsDone', (input, context) => {
    const { id, text } = (input ?? {}) as { id?: unknown; text?: unknown }
    panelHub.get(sessionKey(input, context))?.saveActionsDone(Number(id), typeof text === 'string' ? text : null)
    return { ok: true }
  })

  // JDT LS workspace commands a tab may run: queries, and edits applied like any workspace edit.
  const QUERY_COMMANDS = new Set(['java.edit.handlePasteEvent', 'vscode.java.test.navigateToTestOrTarget'])
  const EDIT_COMMANDS = new Set(['java.edit.organizeImports'])
  orca.panels.handle('javaCommand', async (input, context) => {
    const { command, arguments: args } = (input ?? {}) as { command?: unknown; arguments?: unknown }
    const key = sessionKey(input, context)
    const hub = panelHub.get(key)
    if (!hub) throw new Error(t(M.notAttached))
    const params = { command, arguments: Array.isArray(args) ? args : [] }
    if (typeof command === 'string' && QUERY_COMMANDS.has(command)) return { result: (await hub.query('workspace/executeCommand', params, 60_000)) ?? null }
    if (typeof command === 'string' && EDIT_COMMANDS.has(command)) return hub.requestEdit(key, 'workspace/executeCommand', params)
    throw new Error(`${String(command)} is not allowed`)
  })

  // "New Java Class…": the tab says where and what; the file is made here and opened in Orca.
  orca.panels.handle('newFile', async (input) => {
    const { path: target, text } = (input ?? {}) as { path?: unknown; text?: unknown }
    if (typeof target !== 'string' || typeof text !== 'string' || !/\.java$/i.test(target)) return { ok: false }
    const file = path.resolve(target)
    if (!(await workspaces()).some((w) => inside(w.path, file))) return { ok: false, reason: t(M.notInWorkspace, file) }
    if (existsSync(file)) return { ok: false, reason: t(M.fileExists, file) }
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, text, { flag: 'wx' })
    return openInOrca(file, { start: { line: 2, character: 0 }, end: { line: 2, character: 0 } })
  })

  // Where each file was last looked at, so reopening it goes back there.
  const views = new ViewStates(path.join(stateRoot(), 'state', 'views.json'))
  flushViews = () => views.flush()
  orca.panels.handle('viewState', (input) => {
    const { file, state } = (input ?? {}) as { file?: unknown; state?: unknown }
    if (typeof file !== 'string') return { state: null }
    if (state !== undefined) views.set(file, state)
    return { state: state === undefined ? views.get(file) : null }
  })

  // The text last copied in a Java tab and its file, so a paste in another tab can bring imports.
  let lastCopy: { text: string; uri: string; at: number } | null = null
  orca.panels.handle('copied', (input) => {
    const { text, uri } = (input ?? {}) as { text?: unknown; uri?: unknown }
    if (typeof text === 'string' && typeof uri === 'string' && text.length < 1_000_000) lastCopy = { text, uri, at: Date.now() }
    return { ok: true }
  })
  orca.panels.handle('copiedFrom', (input) => {
    const text = (input as { text?: unknown } | undefined)?.text
    const fresh = lastCopy && Date.now() - lastCopy.at < 60 * 60_000 && lastCopy.text.replace(/\r\n/g, '\n') === String(text ?? '').replace(/\r\n/g, '\n')
    return { uri: fresh ? lastCopy!.uri : null }
  })

  // Agents in Orca terminals hear about the compile errors their edits leave (src/worker/agentWatch.ts).
  const agents = createAgentWatch({
    hubs: () => hubs.values(),
    workspaceOf: async (file) =>
      (await workspaces())
        .filter((w) => inside(w.path, file))
        .sort((a, b) => b.path.length - a.path.length)[0]?.path ?? null,
    enabled: async () => ((await orca.settings.get()) as Settings).agentDiagnostics !== 'off',
    log,
    startFor: (file) => {
      void projectOf(file)
        .then((root) => (root ? agentHub(root) : null))
        .catch(() => {
          // Still starting after the wait, or it failed: the next edit tries again.
        })
    },
  })
  orca.hooks.on('agent.tool.before', (event) => agents.before(event as ToolEvent))
  orca.hooks.on('agent.tool.after', (event) => agents.after(event as ToolEvent))

  orca.panels.handle('detach', (input, context) => {
    const key = sessionKey(input, context)
    panelHub.get(key)?.detach(key)
    panelHub.delete(key)
    return { ok: true }
  })
}

export function deactivate(): void {
  flushViews?.()
  stopQueries?.()
  for (const hub of hubs.values()) hub.dispose()
  hubs.clear()
}
