// Everything JDT LS needs to start: the server itself, the Java that runs it, Lombok, and the JDKs
// projects compile against. Paths in the plugin settings win; otherwise the pinned builds in
// components.ts are downloaded once (provision.ts).

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { JAVA_DEBUG, JAVA_TEST, JDTLS, LOMBOK, NOT_BUNDLES, SERVER_JAVA_MIN, jreComponent, type Component } from './components'
import { buildRuntimes, compareVersions, detectJdks, readJdk, type Jdk, type RuntimeEntry } from './jdks'
import { downloadedJdkHomes } from './jdkDownload'
import { userEnv } from './hostEnv'
import { chooseLombok, type LombokChoice } from './lombok'
import { deepMerge, readProjectJava, splitArgs, userJava, type JavaOverrides, type JavaPluginSettings, type ProjectJava } from './javaConfig'
import { collectGarbage, configureDownloads, ensure, installed, stateRoot, touch, type Progress } from './provision'
import { messages, t, type Message } from '../i18n'

const M = messages({
  offlineHint: {
    en: 'Company network: set “Download proxy” in the plugin settings. Offline: turn off “Download JDT LS automatically” and set “JDT LS folder” and “Java for the language server”.',
    zh: '公司網路：在插件設定填「Download proxy」。離線：關掉「Download JDT LS automatically」並設定「JDT LS folder」與「Java for the language server」。',
  },
  jdtlsFolderInvalid: {
    en: 'The plugin setting “JDT LS folder” is not a JDT LS install (no plugins/org.eclipse.equinox.launcher_*.jar): {0}',
    zh: '插件設定「JDT LS folder」不是 JDT LS（找不到 plugins/org.eclipse.equinox.launcher_*.jar）：{0}',
  },
  jdtlsMissing: {
    en: 'JDT LS not found: “Download JDT LS automatically” is off in the plugin settings. Set “JDT LS folder”.',
    zh: '找不到 JDT LS：插件設定「Download JDT LS automatically」已關閉，請設定「JDT LS folder」。',
  },
  serverJavaInvalid: {
    en: 'The plugin setting “Java for the language server” is not a Java install folder: {0}',
    zh: '插件設定的「Java for the language server」不是 Java 安裝資料夾：{0}',
  },
  serverJavaTooOld: {
    en: 'JDT LS needs Java {0} or newer to run, but the plugin setting points at Java {1}: {2}',
    zh: 'JDT LS 需要 Java {0} 以上才能執行，插件設定的是 Java {1}：{2}',
  },
  serverJavaMissing: {
    en: 'No Java {0}+ found to run JDT LS: “Download JDT LS automatically” is off in the plugin settings. Install JDK {0} or newer, or set “Java for the language server”.',
    zh: '找不到 Java {0}+ 來執行 JDT LS：插件設定「Download JDT LS automatically」已關閉，請安裝 JDK {0} 以上，或指定「Java for the language server」。',
  },
  noJavaForPlatform: {
    en: 'There is no Java to download automatically for this platform ({0}). Install JDK {1} or newer, or set “Java for the language server” in the plugin settings.',
    zh: '這個平台（{0}）沒有可以自動下載的 Java，請安裝 JDK {1} 以上，或在插件設定指定「Java for the language server」。',
  },
  noDebuggerOff: {
    en: 'No debugger (run and debug): “Download JDT LS automatically” is off',
    zh: '沒有偵錯工具（執行與偵錯）：「Download JDT LS automatically」已關閉',
  },
  noDebuggerFailed: { en: 'No debugger (run and debug): the download failed', zh: '沒有偵錯工具（執行與偵錯）：下載失敗' },
  noTestRunnerOff: { en: 'No test runner: “Download JDT LS automatically” is off', zh: '沒有測試執行器：「Download JDT LS automatically」已關閉' },
  noTestRunnerFailed: { en: 'No test runner: the download failed', zh: '沒有測試執行器：下載失敗' },
  extraJdkInvalid: { en: '{0} in “More project JDKs” is not a Java install folder; skipped', zh: '「More project JDKs」裡的 {0} 不是 Java 安裝資料夾，已略過' },
  defaultJdkInvalid: {
    en: 'The plugin setting “Default project JDK” is not a Java install folder: {0}',
    zh: '插件設定「Default project JDK」不是 Java 安裝資料夾：{0}',
  },
  jdtlsIncomplete: { en: 'The JDT LS folder is incomplete: {0}', zh: 'JDT LS 資料夾不完整：{0}' },
  heapInvalid: {
    en: '“Language server max heap” {0} is not a valid size (for example 2G, 1536m); using 2G',
    zh: '「Language server max heap」{0} 格式不對（例如 2G、1536m），改用 2G',
  },
  serverJavaIsJre: {
    en: 'The Java running JDT LS ({0}) has no jdk.jdi module (it is a JRE, not a JDK), so running, debugging and tests are not available. Point “Java for the language server” at a JDK 21 or newer, or clear it to use the one the plugin downloads',
    zh: '執行 JDT LS 的 Java（{0}）沒有 jdk.jdi 模組（是 JRE 而不是 JDK），所以不能執行、偵錯和跑測試；請把「Java for the language server」改成 JDK 21 以上，或清空它改用插件下載的版本',
  },
  // describeRuntime
  originSetting: { en: 'plugin setting', zh: '插件設定' },
  originManaged: { en: 'downloaded by the plugin', zh: '插件下載' },
  originLocal: { en: 'installed on this machine', zh: '本機安裝' },
  originDetected: { en: 'found on this machine', zh: '本機偵測' },
  lombokFromSetting: { en: 'plugin setting', zh: '插件設定' },
  lombokFromProject: { en: 'the version the project uses', zh: '專案使用的版本' },
  lombokBundled: { en: 'bundled with the plugin', zh: '插件內建' },
  lombokOff: { en: 'off', zh: '關閉' },
  lombokOffNote: { en: 'off ({0})', zh: '關閉（{0}）' },
  lombokUsed: { en: '{0} ({1})  {2}', zh: '{0}（{1}）  {2}' },
  lombokUsedNote: { en: '{0} ({1}; {2})  {3}', zh: '{0}（{1}；{2}）  {3}' },
  project: { en: 'Project: {0}', zh: '專案：{0}' },
  jdtlsLine: { en: 'JDT LS {0} ({1})  {2}', zh: 'JDT LS {0}（{1}）  {2}' },
  serverJavaLine: { en: 'Java running JDT LS: {0} ({1})  {2}', zh: '執行 JDT LS 的 Java {0}（{1}）  {2}' },
  maxHeap: { en: 'Max heap {0}', zh: '最大記憶體 {0}' },
  lightweight: {
    en: 'Lightweight mode (LightWeight): syntax-level features only, the project is not imported; no type error checking, refactoring, or run / debug / test',
    zh: '輕量模式（LightWeight）：只有語法層級的功能，不匯入專案；沒有類型錯誤檢查、重構、執行／偵錯／測試',
  },
  untrusted: {
    en: 'The project is not trusted, so it runs in lightweight mode: its build is not imported and its own settings and Lombok are not used. Trust it from the language server menu in the status bar.',
    zh: '這個專案還沒被信任，所以用輕量模式：不匯入它的建置，也不用它自己的設定和 Lombok。可以從狀態列的語言伺服器選單信任它。',
  },
  runBundlesLoaded: { en: 'Run / debug / test: {0} JDT LS extension bundles loaded', zh: '執行／偵錯／測試：已載入 {0} 個 JDT LS 擴充元件' },
  runBundlesOff: { en: 'Run / debug / test: not enabled', zh: '執行／偵錯／測試：未啟用' },
  workData: { en: 'JDT LS workspace data: {0}', zh: 'JDT LS 工作資料：{0}' },
  projectJdk: { en: 'Project JDK {0}  {1}', zh: '專案 JDK {0}  {1}' },
  projectJdkDefault: { en: 'Project JDK {0} (default)  {1}', zh: '專案 JDK {0}（預設）  {1}' },
  noProjectJdk: {
    en: 'Project JDK: none found (set JAVA_HOME, or add a JDK in the plugin settings)',
    zh: '專案 JDK：沒有找到（設定 JAVA_HOME，或在插件設定加入 JDK）',
  },
  extraVmArgs: { en: 'Extra JVM arguments: {0}', zh: '額外的 JVM 參數：{0}' },
  projectSettingsUnreadable: { en: 'Note: the project settings {0} could not be read ({1}); skipped', zh: '注意：專案設定 {0} 讀不懂（{1}），已略過' },
  projectSettings: { en: 'Project settings: {0} ({1} java.* settings)', zh: '專案設定：{0}（{1} 項 java.* 設定）' },
  projectSettingsSkipped: {
    en: 'Note: these project settings can only be set in the plugin settings; skipped: {0}',
    zh: '注意：專案設定裡這些項目只能在插件設定指定，已略過：{0}',
  },
  listSeparator: { en: ', ', zh: '、' },
  warning: { en: 'Note: {0}', zh: '注意：{0}' },
})

/** Plugin settings (see orca-plugin.json `contributes.settings`). Empty means automatic. */
export type Settings = JavaPluginSettings & {
  jdtlsHome?: string
  serverJavaHome?: string
  lombokJar?: string
  projectJavaHome?: string
  javaRuntimes?: string
  hotCodeReplace?: string
  agentQueries?: boolean
  language?: string
  detectJdks?: boolean
  autoDownload?: boolean
  downloadProxy?: string
  maxHeap?: string
  launchMode?: string
  agentDiagnostics?: string
  formatOnSave?: boolean
  formatOnSaveMode?: string
  vmArgs?: string
  projectSettings?: boolean
  trace?: boolean
}

type Origin = 'setting' | 'managed' | 'local'

/** What every project's JDT LS shares. */
export type BaseRuntime = {
  java: string
  javaHome: string
  javaVersion: string
  javaMajor: number
  javaOrigin: Origin | 'detected'
  jdtlsHome: string
  jdtlsVersion: string
  jdtlsOrigin: Origin
  launcher: string
  sharedConfig: string
  configDir: string
  dataRoot: string
  bundledLombok: { jar: string; version: string } | null
  lombokSetting: string
  maxHeap: string
  /** Syntax server only: outline, syntax errors and navigation inside the sources, no project import. */
  lightweight: boolean
  /** Where the syntax server keeps its OSGi state, for a project that is not trusted. */
  syntaxConfig: { sharedConfig: string; configDir: string }
  /** `java.configuration.runtimes`. */
  runtimes: RuntimeEntry[]
  /** JDT LS extension jars (debugger, test runner); empty when they could not be downloaded. */
  bundles: string[]
  /** The test runner's install folder (its runner jar goes on TestNG classpaths), or null. */
  testHome: string | null
  /** Extra JVM arguments for JDT LS. */
  vmArgs: string[]
  /** `java.*` from the plugin settings, over the defaults. */
  userJava: JavaOverrides
  /** Whether a project's `.vscode/settings.json` is read. */
  useProjectSettings: boolean
  /** Log LSP traffic to the plugin log. */
  trace: boolean
  /** Settings that pointed at something unusable; shown in the runtime info. */
  warnings: string[]
}

/** One project's launch: the shared parts plus its Lombok. `untrusted`: lightweight because the project is not trusted. */
export type Runtime = BaseRuntime & { lombok: LombokChoice; project: ProjectJava; untrusted?: boolean }

/** Where scripts/install-jdtls.ps1 puts JDT LS, a JDK and Lombok (used when downloading fails or is off). */
const LOCAL_ROOT = path.join(os.homedir(), '.local', 'share', 'jdtls')

function newest(dir: string, pattern: RegExp): string | null {
  if (!existsSync(dir)) return null
  const names = readdirSync(dir).filter((name) => pattern.test(name))
  names.sort((a, b) => compareVersions(a.replace(/^\D+/, ''), b.replace(/^\D+/, '')))
  return names.length ? path.join(dir, names[names.length - 1]) : null
}

const javaExe = (home: string) => path.join(home, 'bin', process.platform === 'win32' ? 'java.exe' : 'java')

function jdtlsAt(home: string): { launcher: string; version: string } | null {
  const plugins = path.join(home, 'plugins')
  const launcher = newest(plugins, /^org\.eclipse\.equinox\.launcher_.*\.jar$/)
  if (!launcher) return null
  const core = newest(plugins, /^org\.eclipse\.jdt\.ls\.core_.*\.jar$/)
  const version = core ? /_(\d+\.\d+\.\d+)/.exec(path.basename(core))?.[1] ?? '?' : '?'
  return { launcher, version }
}

async function resolveJdtls(settings: Settings, progress: Progress): Promise<{ home: string; origin: Origin }> {
  const configured = settings.jdtlsHome?.trim()
  if (configured) {
    if (!jdtlsAt(configured)) throw new Error(t(M.jdtlsFolderInvalid, configured))
    return { home: configured, origin: 'setting' }
  }
  const managed = installed(JDTLS)
  if (managed) return { home: managed, origin: 'managed' }
  const local = newest(LOCAL_ROOT, /^jdtls-/)
  const usableLocal = local && jdtlsAt(local) ? local : null
  if (settings.autoDownload === false) {
    if (usableLocal) return { home: usableLocal, origin: 'local' }
    throw new Error(t(M.jdtlsMissing))
  }
  try {
    return { home: await ensure(JDTLS, progress), origin: 'managed' }
  } catch (error) {
    if (usableLocal) return { home: usableLocal, origin: 'local' }
    throw new Error(`${(error as Error).message}\n${t(M.offlineHint)}`)
  }
}

async function resolveServerJava(settings: Settings, detected: () => Jdk[], progress: Progress): Promise<{ jdk: Jdk; origin: BaseRuntime['javaOrigin'] }> {
  const configured = settings.serverJavaHome?.trim()
  if (configured) {
    const jdk = readJdk(configured)
    if (!jdk) throw new Error(t(M.serverJavaInvalid, configured))
    if (jdk.major < SERVER_JAVA_MIN) throw new Error(t(M.serverJavaTooOld, SERVER_JAVA_MIN, jdk.version, configured))
    return { jdk, origin: 'setting' }
  }
  const component = jreComponent()
  const read = (home: string | null) => (home ? readJdk(home) : null)
  const managed = component ? read(installed(component)) : null
  if (managed) return { jdk: managed, origin: 'managed' }
  const onMachine = () => detected().find((j) => j.major >= SERVER_JAVA_MIN && j.debugger) ?? detected().find((j) => j.major >= SERVER_JAVA_MIN) ?? null
  if (component && settings.autoDownload !== false) {
    try {
      const jdk = read(await ensure(component, progress))
      if (jdk) return { jdk, origin: 'managed' }
    } catch (error) {
      const fallback = onMachine()
      if (fallback) return { jdk: fallback, origin: 'detected' }
      throw new Error(`${(error as Error).message}\n${t(M.offlineHint)}`)
    }
  }
  const fallback = onMachine()
  if (fallback) return { jdk: fallback, origin: 'detected' }
  throw new Error(
    component
      ? t(M.serverJavaMissing, SERVER_JAVA_MIN)
      : t(M.noJavaForPlatform, `${process.platform}-${process.arch}`, SERVER_JAVA_MIN),
  )
}

async function resolveBundledLombok(settings: Settings, progress: Progress, log: (line: string) => void): Promise<BaseRuntime['bundledLombok']> {
  if (settings.lombokJar?.trim() === 'off') return null
  const managed = installed(LOMBOK)
  if (managed) return { jar: managed, version: LOMBOK.version }
  const local = newest(LOCAL_ROOT, /^lombok-.*\.jar$/)
  const fromLocal = () => (local ? { jar: local, version: /lombok-(.+)\.jar$/.exec(path.basename(local))?.[1] ?? '?' } : null)
  if (settings.autoDownload === false) return fromLocal()
  try {
    return { jar: await ensure(LOMBOK, progress), version: LOMBOK.version }
  } catch (error) {
    log(`[runtime] Lombok unavailable: ${(error as Error).message}`)
    return fromLocal()
  }
}

/** The debugger and test runner bundles. Without them editing still works, so failures only warn. */
async function resolveBundles(settings: Settings, progress: Progress, log: (line: string) => void, warnings: string[]): Promise<{ bundles: string[]; testHome: string | null }> {
  const bundles: string[] = []
  let testHome: string | null = null
  for (const component of [JAVA_DEBUG, JAVA_TEST]) {
    let home = installed(component)
    if (!home && settings.autoDownload !== false) {
      try {
        home = await ensure(component, progress)
      } catch (error) {
        log(`[runtime] ${component.title.en} unavailable: ${(error as Error).message}`)
      }
    }
    if (!home) {
      const off = settings.autoDownload === false
      warnings.push(t(component === JAVA_DEBUG ? (off ? M.noDebuggerOff : M.noDebuggerFailed) : off ? M.noTestRunnerOff : M.noTestRunnerFailed))
      continue
    }
    if (component === JAVA_TEST) testHome = home
    for (const name of readdirSync(home)) if (name.endsWith('.jar') && !NOT_BUNDLES.test(name)) bundles.push(path.join(home, name))
  }
  return { bundles: bundles.sort(), testHome }
}

/** Project JDKs: the default one, the listed ones, and (unless turned off) every one found. */
function resolveProjectJdks(settings: Settings, detected: () => Jdk[], warnings: string[]): RuntimeEntry[] {
  const configured: Jdk[] = []
  const lines = (settings.javaRuntimes ?? '')
    .split(/\r?\n|;/)
    .map((line) => line.trim().replace(/^"|"$/g, ''))
    .filter((line) => line && !line.startsWith('#'))
  for (const line of lines) {
    const jdk = readJdk(line)
    if (jdk) configured.push(jdk)
    else warnings.push(t(M.extraJdkInvalid, line))
  }
  const defaultHome = settings.projectJavaHome?.trim()
  let preferred: Jdk | null = null
  if (defaultHome) {
    preferred = readJdk(defaultHome)
    if (!preferred) warnings.push(t(M.defaultJdkInvalid, defaultHome))
  }
  const javaHome = userEnv('JAVA_HOME').trim()
  if (!preferred && javaHome) preferred = readJdk(javaHome)
  // JDKs downloaded for projects count even with detection off: the person asked for them.
  const downloaded = downloadedJdkHomes().map((home) => readJdk(home)).filter((j): j is Jdk => j !== null)
  return buildRuntimes(configured, settings.detectJdks === false ? downloaded : [...detected(), ...downloaded], preferred)
}

const HEAP = /^\d+[kKmMgG]?$/

/**
 * Resolves (downloading if needed) what every project's JDT LS shares. `progress` reports
 * downloads for the status bar.
 */
export async function resolveBase(settings: Settings, progress: Progress, log: (line: string) => void): Promise<BaseRuntime> {
  const warnings: string[] = []
  configureDownloads({ proxy: settings.downloadProxy })
  let jdks: Jdk[] | null = null
  const detected = () => (jdks ??= detectJdks())
  // Downloads run side by side; each reports its own progress.
  const [jdtls, server, bundledLombok, extensions] = await Promise.all([
    resolveJdtls(settings, progress),
    resolveServerJava(settings, detected, progress),
    resolveBundledLombok(settings, progress, log),
    resolveBundles(settings, progress, log, warnings),
  ])
  const info = jdtlsAt(jdtls.home)
  if (!info) throw new Error(t(M.jdtlsIncomplete, jdtls.home))
  const lightweight = settings.launchMode === 'LightWeight'
  const root = stateRoot()
  // Separate from the `jdtls` CLI wrapper's data dir: two JDT LS processes must never share one.
  const dataRoot = path.join(root, 'data')
  // Per JDT LS install: the OSGi configuration area caches the bundle state of one install.
  const osgi = (syntax: boolean) => ({
    sharedConfig: path.join(jdtls.home, `config_${syntax ? 'ss_' : ''}${process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux'}`),
    configDir: path.join(root, 'config', `${path.basename(jdtls.home)}-${hash(jdtls.home.toLowerCase()).slice(0, 8)}${syntax ? '-ss' : ''}`),
  })
  const { sharedConfig, configDir } = osgi(lightweight)
  const syntaxConfig = osgi(true)
  mkdirSync(dataRoot, { recursive: true })
  mkdirSync(configDir, { recursive: true })
  mkdirSync(syntaxConfig.configDir, { recursive: true })
  const heap = settings.maxHeap?.trim() ?? ''
  if (heap && !HEAP.test(heap)) warnings.push(t(M.heapInvalid, heap))
  // Bundles JDT LS already has (same file name: same name and version) fail to install twice.
  const own = new Set(readdirSync(path.join(jdtls.home, 'plugins')))
  let bundles = extensions.bundles.filter((jar) => !own.has(path.basename(jar)))
  // The syntax server has no projects to run, debug or test.
  if (lightweight) bundles = []
  if (bundles.length && !server.jdk.debugger) {
    warnings.push(t(M.serverJavaIsJre, server.jdk.home))
    bundles = []
  }
  const jre = jreComponent()
  const pinned: Component[] = [JDTLS, LOMBOK, JAVA_DEBUG, JAVA_TEST, ...(jre ? [jre] : [])]
  for (const component of pinned) void touch(component)
  void collectGarbage(pinned, log)
  return {
    java: javaExe(server.jdk.home),
    javaHome: server.jdk.home,
    javaVersion: server.jdk.version,
    javaMajor: server.jdk.major,
    javaOrigin: server.origin,
    jdtlsHome: jdtls.home,
    jdtlsVersion: info.version,
    jdtlsOrigin: jdtls.origin,
    launcher: info.launcher,
    sharedConfig,
    configDir,
    syntaxConfig,
    dataRoot,
    bundledLombok,
    lombokSetting: settings.lombokJar?.trim() ?? '',
    maxHeap: heap && HEAP.test(heap) ? heap : '2G',
    lightweight,
    runtimes: resolveProjectJdks(settings, detected, warnings),
    bundles,
    testHome: extensions.testHome,
    vmArgs: splitArgs(settings.vmArgs),
    userJava: userJava(settings, IMPORT_EXCLUSIONS, warnings),
    useProjectSettings: settings.projectSettings !== false,
    trace: settings.trace === true,
    warnings,
  }
}

/**
 * The launch for one project root: chooses its Lombok. A project that is not `trusted` gets the
 * syntax server (its build is not imported), and neither its settings file nor its Lombok is used.
 */
export function forProject(base: BaseRuntime, root: string, trusted = true): Runtime {
  const none: ProjectJava = { tree: { java: {} }, count: 0, skipped: [], file: null }
  if (!trusted) {
    const syntax: BaseRuntime = base.lightweight ? base : { ...base, ...base.syntaxConfig, lightweight: true, bundles: [] }
    return { ...syntax, lombok: chooseLombok(root, base.lombokSetting, base.bundledLombok, false), project: none, untrusted: true }
  }
  const project: ProjectJava = base.useProjectSettings ? readProjectJava(root) : none
  return { ...base, lombok: chooseLombok(root, base.lombokSetting, base.bundledLombok), project }
}

const hash = (text: string) => createHash('sha256').update(text).digest('hex')

/** The JDT LS workspace (index, build state) of one project root. */
export function dataDir(runtime: BaseRuntime, root: string): string {
  return dataDirFor(runtime.dataRoot, root, runtime.lightweight)
}

/** The same, from the data folder: the syntax server keeps its own workspace, the two never open the same one. */
export function dataDirFor(dataRoot: string, root: string, lightweight: boolean): string {
  const id = hash(root.toLowerCase()).slice(0, 16)
  return path.join(dataRoot, `${path.basename(root).replace(/[^\w.-]/g, '_')}-${id}${lightweight ? '-ss' : ''}`)
}

/** JVM arguments matching JDT LS's own bin/jdtls.py, plus Lombok. */
export function serverArgs(runtime: Runtime, root: string): string[] {
  return [
    // jdtls.py adds these on Java 24+, whose XML limits break reading some Maven metadata.
    ...(runtime.javaMajor >= 24 ? ['-Djdk.xml.maxGeneralEntitySizeLimit=0', '-Djdk.xml.totalEntitySizeLimit=0'] : []),
    '-Declipse.application=org.eclipse.jdt.ls.core.id1',
    ...(runtime.lightweight ? ['-Dsyntaxserver=true'] : []),
    '-Dosgi.bundles.defaultStartLevel=4',
    '-Declipse.product=org.eclipse.jdt.ls.core.product',
    '-Dosgi.checkConfiguration=true',
    `-Dosgi.sharedConfiguration.area=${runtime.sharedConfig}`,
    '-Dosgi.sharedConfiguration.area.readOnly=true',
    '-Dosgi.configuration.cascaded=true',
    // Jars are read rather than memory-mapped, so Windows builds can replace them.
    '-Dsun.zip.disableMemoryMapping=true',
    '-Dfile.encoding=UTF-8',
    '-Xms256m',
    `-Xmx${runtime.maxHeap}`,
    '-XX:+UseParallelGC',
    '-XX:GCTimeRatio=4',
    '-XX:AdaptiveSizePolicyWeight=90',
    '--add-modules=ALL-SYSTEM',
    '--add-opens',
    'java.base/java.util=ALL-UNNAMED',
    '--add-opens',
    'java.base/java.lang=ALL-UNNAMED',
    ...(runtime.lombok.jar ? [`-javaagent:${runtime.lombok.jar}`] : []),
    // After ours, so a person's -Xmx or -XX flag wins.
    ...runtime.vmArgs,
    '-jar',
    runtime.launcher,
    '-configuration',
    runtime.configDir,
    '-data',
    dataDir(runtime, root),
  ]
}

/** Two runtimes start JDT LS the same way (else a running one must restart to pick changes up). */
export function launchKey(runtime: Runtime, root: string): string {
  return JSON.stringify([runtime.java, serverArgs(runtime, root), runtime.bundles])
}

/** For the runtime info view and bug reports. */
export function describeRuntime(runtime: Runtime, root: string): string[] {
  const origins: Record<BaseRuntime['javaOrigin'], Message> = { setting: M.originSetting, managed: M.originManaged, local: M.originLocal, detected: M.originDetected }
  const sources: Record<Exclude<LombokChoice['source'], 'off'>, Message> = { setting: M.lombokFromSetting, project: M.lombokFromProject, bundled: M.lombokBundled }
  const lombok = runtime.lombok
  const lombokText =
    lombok.source === 'off'
      ? lombok.note
        ? t(M.lombokOffNote, lombok.note)
        : t(M.lombokOff)
      : lombok.note
        ? t(M.lombokUsedNote, lombok.version ?? '?', t(sources[lombok.source]), lombok.note, lombok.jar)
        : t(M.lombokUsed, lombok.version ?? '?', t(sources[lombok.source]), lombok.jar)
  return [
    t(M.project, root),
    t(M.jdtlsLine, runtime.jdtlsVersion, t(origins[runtime.jdtlsOrigin]), runtime.jdtlsHome),
    t(M.serverJavaLine, runtime.javaVersion, t(origins[runtime.javaOrigin]), runtime.javaHome),
    `Lombok ${lombokText}`,
    t(M.maxHeap, runtime.maxHeap),
    ...(runtime.lightweight ? [t(runtime.untrusted ? M.untrusted : M.lightweight)] : []),
    runtime.bundles.length ? t(M.runBundlesLoaded, runtime.bundles.length) : t(M.runBundlesOff),
    t(M.workData, dataDir(runtime, root)),
    ...(runtime.runtimes.length
      ? runtime.runtimes.map((r) => t(r.default ? M.projectJdkDefault : M.projectJdk, r.name, r.path))
      : [t(M.noProjectJdk)]),
    ...(runtime.vmArgs.length ? [t(M.extraVmArgs, runtime.vmArgs.join(' '))] : []),
    ...(runtime.project.file
      ? [
          runtime.project.error
            ? t(M.projectSettingsUnreadable, runtime.project.file, runtime.project.error)
            : t(M.projectSettings, runtime.project.file, runtime.project.count),
          ...(runtime.project.skipped.length ? [t(M.projectSettingsSkipped, runtime.project.skipped.join(t(M.listSeparator)))] : []),
        ]
      : []),
    ...runtime.warnings.map((w) => t(M.warning, w)),
  ]
}

/** `java.*` settings, sent as initializationOptions and as answers to workspace/configuration. */
export function javaSettings(runtime: Runtime): Record<string, any> {
  const settings = deepMerge(defaultJavaSettings(runtime), runtime.userJava, runtime.project.tree)
  // Never a project's or a pasted setting's choice: JDT LS runs on the Java this plugin picked.
  settings.java.home = null
  return settings
}

const IMPORT_EXCLUSIONS = ['**/node_modules/**', '**/.metadata/**', '**/archetype-resources/**', '**/META-INF/maven/**']

function defaultJavaSettings(runtime: BaseRuntime): Record<string, any> {
  return {
    java: {
      home: null,
      configuration: {
        updateBuildConfiguration: 'automatic',
        runtimes: runtime.runtimes,
      },
      import: {
        maven: { enabled: true },
        gradle: { enabled: true, wrapper: { enabled: true } },
        exclusions: IMPORT_EXCLUSIONS,
        generatesMetadataFilesAtProjectRoot: false,
      },
      maven: { downloadSources: false, updateSnapshots: false },
      autobuild: { enabled: true },
      completion: {
        enabled: true,
        guessMethodArguments: 'insertBestGuessedArguments',
        favoriteStaticMembers: [
          'org.junit.jupiter.api.Assertions.*',
          'org.mockito.Mockito.*',
          'org.mockito.ArgumentMatchers.*',
          'java.util.Objects.requireNonNull',
          'java.util.Objects.requireNonNullElse',
        ],
        importOrder: ['#', 'java', 'javax', 'org', 'com', ''],
        // Keep JDK internals out of completion and import quick fixes.
        filteredTypes: ['java.awt.*', 'com.sun.*', 'sun.*', 'jdk.*', 'org.graalvm.*', 'io.micrometer.shaded.*'],
      },
      signatureHelp: { enabled: true, description: { enabled: true } },
      // The editor's insertSpaces / tabSize go here; refactorings and quick fixes use them.
      format: { enabled: true, onType: { enabled: true }, insertSpaces: true, tabSize: 4 },
      saveActions: { organizeImports: false },
      implementationsCodeLens: { enabled: false },
      implementationCodeLens: 'none',
      referencesCodeLens: { enabled: false },
      // The usual annotation lists; used once null analysis is turned on.
      compile: {
        nullAnalysis: {
          mode: 'disabled',
          nonnull: ['javax.annotation.Nonnull', 'jakarta.annotation.Nonnull', 'org.eclipse.jdt.annotation.NonNull', 'org.springframework.lang.NonNull', 'org.jspecify.annotations.NonNull'],
          nullable: ['javax.annotation.Nullable', 'jakarta.annotation.Nullable', 'org.eclipse.jdt.annotation.Nullable', 'org.springframework.lang.Nullable', 'org.jspecify.annotations.Nullable'],
          nonnullbydefault: ['javax.annotation.ParametersAreNonnullByDefault', 'org.eclipse.jdt.annotation.NonNullByDefault', 'org.springframework.lang.NonNullApi', 'org.jspecify.annotations.NullMarked'],
        },
      },
      inlayHints: { parameterNames: { enabled: 'literals' } },
      sources: { organizeImports: { starThreshold: 99, staticStarThreshold: 99 } },
      symbols: { includeSourceMethodDeclarations: true },
      // Recheck every open file when a dependency changes, not just the edited one.
      edit: { validateAllOpenBuffersOnChanges: true },
      errors: { incompleteClasspath: { severity: 'warning' } },
    },
  }
}

/** Value at `section` (`java.format`, ...) of the settings tree, or null. */
export function settingAt(settings: Record<string, any>, section?: string): any {
  if (!section) return settings
  let value: any = settings
  for (const key of section.split('.')) {
    if (value == null || typeof value !== 'object') return null
    value = value[key]
  }
  return value ?? null
}
