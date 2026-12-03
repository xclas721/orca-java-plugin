// Maven and Gradle from the editor: which tool a project uses, the goals worth offering, and the
// command line that runs them in an Orca terminal. The terminal starts in the workspace folder and
// its shell is the user's, so the command avoids `cd` and shell operators: Maven and Gradle are
// pointed at the project with their own flags instead.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { messages, t } from '../i18n'

const M = messages({
  mvnCleanInstall: { en: 'Clean, build and install to the local repository', zh: '清除後建置並安裝到本機儲存庫' },
  mvnCleanPackage: { en: 'Clean and package', zh: '清除後打包' },
  compile: { en: 'Compile', zh: '編譯' },
  test: { en: 'Run the tests', zh: '執行測試' },
  mvnVerify: { en: 'Run the tests and integration tests', zh: '執行測試和整合測試' },
  mvnClean: { en: 'Delete target', zh: '清除 target' },
  mvnInstallSkipTests: { en: 'Build and install, skipping tests', zh: '建置並安裝，略過測試' },
  dependencyTree: { en: 'Show the dependency tree', zh: '顯示相依樹' },
  mvnDependencyUpdates: { en: 'Check for newer versions of dependencies', zh: '檢查相依套件的新版本' },
  springBootRun: { en: 'Start the Spring Boot application', zh: '啟動 Spring Boot 應用程式' },
  quarkusDev: { en: 'Start Quarkus in dev mode', zh: '以開發模式啟動 Quarkus' },
  gradleBuild: { en: 'Build and run the tests', zh: '建置並執行測試' },
  gradleCleanBuild: { en: 'Clean and build', zh: '清除後建置' },
  gradleAssemble: { en: 'Package only, without running tests', zh: '只打包，不跑測試' },
  gradleCheck: { en: 'Run all checks', zh: '執行所有檢查' },
  gradleClean: { en: 'Delete build', zh: '清除 build' },
  gradleTasks: { en: 'List all tasks', zh: '列出所有 task' },
  gradleRun: { en: 'Run the application (application plugin)', zh: '執行應用程式（application plugin）' },
})

export type BuildGoal = { goals: string; description: string }
export type BuildInfo = {
  tool: 'maven' | 'gradle'
  /** The project has a wrapper script (mvnw / gradlew), which is used instead of the one on PATH. */
  wrapper: boolean
  /** The build file's folder: the project root, or the nearest parent that has one. */
  dir: string
  goals: BuildGoal[]
  /** Modules of a multi-module build: Maven module paths (`services/api`), Gradle project paths (`:api`). */
  modules: string[]
}

const GRADLE_FILES = ['build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts']

function readText(file: string): string {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

/** The folder that holds the wrapper for `dir`: itself or a parent (multi-module builds keep one at the top). */
function wrapperDir(dir: string, names: string[], stop: string): string | null {
  let current = dir
  for (let i = 0; i < 8; i++) {
    if (names.some((name) => existsSync(path.join(current, name)))) return current
    const parent = path.dirname(current)
    if (parent === current || path.relative(stop, parent).startsWith('..')) return null
    current = parent
  }
  return null
}

/** A module a build file names: it ends up in a command line, so anything but plain path characters is left out. */
const SAFE_MODULE = /^[\w.:/-]{1,200}$/

/** Maven modules listed in a pom (and in the poms of those modules), as paths from `root`. */
export function mavenModules(root: string, depth = 3): string[] {
  const pom = readText(path.join(root, 'pom.xml')).replace(/<!--[\s\S]*?-->/g, '')
  const found: string[] = []
  for (const m of pom.matchAll(/<module>\s*([^<]+?)\s*<\/module>/g)) {
    const module = m[1].split('\\').join('/').replace(/\/pom\.xml$/, '').replace(/\/$/, '')
    if (!module || found.includes(module) || !SAFE_MODULE.test(module)) continue
    found.push(module)
    if (depth > 1) for (const inner of mavenModules(path.join(root, module), depth - 1)) found.push(`${module}/${inner}`)
  }
  return [...new Set(found)]
}

/** Gradle projects included in settings.gradle(.kts), as project paths (`:api`, `:services:web`). */
export function gradleModules(root: string): string[] {
  const settings = (readText(path.join(root, 'settings.gradle')) + '\n' + readText(path.join(root, 'settings.gradle.kts'))).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  const found: string[] = []
  for (const m of settings.matchAll(/\binclude\s*\(?([^\n)]*)/g)) {
    for (const q of m[1].matchAll(/["']([^"']+)["']/g)) {
      const id = q[1].startsWith(':') ? q[1] : `:${q[1]}`
      if (!found.includes(id) && SAFE_MODULE.test(id)) found.push(id)
    }
  }
  return found
}

/** `goals` limited to one module: Maven's -pl (with what it needs, -am), Gradle's :module:task. */
export function moduleGoals(tool: 'maven' | 'gradle', goals: string, module: string): string {
  const words = goals.trim().split(/\s+/)
  if (tool === 'maven') return `${words.join(' ')} -pl ${module} -am`
  return words.map((w) => (w.startsWith('-') || w.startsWith(':') ? w : `${module}:${w}`)).join(' ')
}

/** Runs per request, so the goal descriptions are in the language of the moment. */
export function detectBuild(root: string): BuildInfo | null {
  if (existsSync(path.join(root, 'pom.xml'))) {
    const pom = readText(path.join(root, 'pom.xml'))
    const goals: BuildGoal[] = [
      { goals: 'clean install', description: t(M.mvnCleanInstall) },
      { goals: 'clean package', description: t(M.mvnCleanPackage) },
      { goals: 'compile', description: t(M.compile) },
      { goals: 'test', description: t(M.test) },
      { goals: 'verify', description: t(M.mvnVerify) },
      { goals: 'clean', description: t(M.mvnClean) },
      { goals: 'clean install -DskipTests', description: t(M.mvnInstallSkipTests) },
      { goals: 'dependency:tree', description: t(M.dependencyTree) },
      { goals: 'versions:display-dependency-updates', description: t(M.mvnDependencyUpdates) },
    ]
    if (pom.includes('spring-boot-maven-plugin')) goals.unshift({ goals: 'spring-boot:run', description: t(M.springBootRun) })
    if (pom.includes('quarkus-maven-plugin')) goals.unshift({ goals: 'quarkus:dev', description: t(M.quarkusDev) })
    return { tool: 'maven', wrapper: wrapperDir(root, ['mvnw', 'mvnw.cmd'], path.parse(root).root) !== null, dir: root, goals, modules: mavenModules(root) }
  }
  if (GRADLE_FILES.some((name) => existsSync(path.join(root, name)))) {
    const script = readText(path.join(root, 'build.gradle')) + readText(path.join(root, 'build.gradle.kts'))
    const goals: BuildGoal[] = [
      { goals: 'build', description: t(M.gradleBuild) },
      { goals: 'clean build', description: t(M.gradleCleanBuild) },
      { goals: 'assemble', description: t(M.gradleAssemble) },
      { goals: 'test', description: t(M.test) },
      { goals: 'check', description: t(M.gradleCheck) },
      { goals: 'clean', description: t(M.gradleClean) },
      { goals: 'dependencies', description: t(M.dependencyTree) },
      { goals: 'tasks --all', description: t(M.gradleTasks) },
    ]
    if (script.includes('org.springframework.boot')) goals.unshift({ goals: 'bootRun', description: t(M.springBootRun) })
    if (/\bapplication\b/.test(script)) goals.unshift({ goals: 'run', description: t(M.gradleRun) })
    return { tool: 'gradle', wrapper: wrapperDir(root, ['gradlew', 'gradlew.bat'], path.parse(root).root) !== null, dir: root, goals, modules: gradleModules(root) }
  }
  return null
}

/**
 * Quotes one argument only when it has to be; double quotes work in PowerShell, cmd and POSIX shells.
 * Folder names come from the repository, so one with a character a shell reads inside double quotes
 * is refused.
 */
function quote(text: string): string {
  if (/^[\w.:\\/@=+-]+$/.test(text)) return text
  if (/["`$%!^]/.test(text) || /[^\x20-\x7e]/.test(text)) throw new Error(`A folder name the terminal could misread: ${text}`)
  return `"${text}"`
}

/**
 * The command line for `goals` (as typed: goals, phases and flags separated by spaces).
 * `cwd` is where the terminal starts (the workspace folder).
 */
export function buildCommand(info: BuildInfo, goals: string, cwd: string, platform: NodeJS.Platform = process.platform): string {
  const win = platform === 'win32'
  const p = win ? path.win32 : path.posix
  const wrapperNames = info.tool === 'maven' ? (win ? ['mvnw.cmd'] : ['mvnw']) : win ? ['gradlew.bat'] : ['gradlew']
  const holder = wrapperDir(info.dir, wrapperNames, cwd)
  let program = info.tool === 'maven' ? 'mvn' : 'gradle'
  if (holder) {
    const relative = p.relative(cwd, p.join(holder, wrapperNames[0]))
    // A quoted program needs a call operator in PowerShell but not elsewhere, so a wrapper whose
    // path has spaces (or anything else a shell reads) is left to the tool on PATH.
    if (!relative.startsWith('..') && !p.isAbsolute(relative) && /^[\w.\\/-]+$/.test(relative)) program = `.${p.sep}${relative}`
  }
  const here = p.relative(cwd, info.dir)
  const target = here === '' ? [] : info.tool === 'maven' ? ['-f', quote(p.join(here, 'pom.xml'))] : ['-p', quote(here)]
  return [program, ...target, win ? powershellSafe(goals.trim()) : goals.trim()].join(' ')
}

/**
 * PowerShell (Orca's usual terminal on Windows) splits an unquoted argument that starts with '-' at
 * its first '.': `-Dincludes=org.apache:x` reaches Maven as `-Dincludes=org` and `.apache:x`. Such
 * arguments are double-quoted, which cmd and PowerShell both pass on unchanged.
 */
export function powershellSafe(goals: string): string {
  return goals
    .split(/\s+/)
    .map((arg) => (arg.startsWith('-') && arg.includes('.') && !arg.includes('"') ? `"${arg}"` : arg))
    .join(' ')
}

/** Whether `goals` is something to hand to a shell as build arguments: no operators, no newlines. */
export function validGoals(goals: string): boolean {
  const text = goals.trim()
  return text.length > 0 && text.length <= 500 && !/[\r\n;&|<>`$(){}]/.test(text) && !/[^\x20-\x7e]/.test(text)
}
