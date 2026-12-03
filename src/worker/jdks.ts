// Finds the JDKs on this machine, so a project that targets
// Java 8, 17 and 21 compiles each module against the right one (`java.configuration.runtimes`).

import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathJdks, registryJdks, userEnv } from './hostEnv'
import { downloadedJdkHomes } from './jdkDownload'

export type Jdk = {
  home: string
  /** Full version from `release`, e.g. `17.0.12`. */
  version: string
  /** 8, 11, 17, 21, ... */
  major: number
  /** JDT's execution environment name: `JavaSE-1.8`, `JavaSE-17`. */
  name: string
  /** Has lib/src.zip, so JDK classes open as source rather than decompiled. */
  sources: boolean
  /** Has javac (a JDK rather than a JRE). */
  compiler: boolean
  /** Has the jdk.jdi module, which the debugger needs when this Java runs JDT LS. */
  debugger: boolean
}

const WINDOWS = process.platform === 'win32'
const exe = (name: string) => (WINDOWS ? `${name}.exe` : name)

/** Reads `<home>/release`; null when `home` is not a Java installation. */
export function readJdk(given: string): Jdk | null {
  const home = path.resolve(given)
  try {
    if (!existsSync(path.join(home, 'bin', exe('java')))) return null
    const release = readFileSync(path.join(home, 'release'), 'utf8')
    const version = /^JAVA_VERSION="?([^"\r\n]+)"?/m.exec(release)?.[1]
    if (!version) return null
    const parts = version.split(/[.+_-]/)
    const major = parts[0] === '1' ? Number(parts[1]) : Number(parts[0])
    if (!Number.isFinite(major) || major < 1) return null
    const sources = existsSync(path.join(home, 'lib', 'src.zip')) || existsSync(path.join(home, 'src.zip'))
    const compiler = existsSync(path.join(home, 'bin', exe('javac')))
    const modules = /^MODULES="?([^"\r\n]*)"?/m.exec(release)?.[1]
    // Java 9+ lists its modules; a Java 8 JDK has the debugger in tools.jar.
    const debug = modules !== undefined ? modules.split(/\s+/).includes('jdk.jdi') : compiler
    return { home, version, major, name: major <= 8 ? `JavaSE-1.${major}` : `JavaSE-${major}`, sources, compiler, debugger: debug }
  } catch {
    return null
  }
}

function children(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map((entry) => path.join(dir, entry.name))
  } catch {
    return []
  }
}

/** A JDK folder, or its macOS bundle form (`<x>.jdk/Contents/Home`). */
function homesIn(dir: string): string[] {
  const out: string[] = []
  for (const child of children(dir)) {
    out.push(child)
    const mac = path.join(child, 'Contents', 'Home')
    if (existsSync(mac)) out.push(mac)
  }
  return out
}

/** Places JDK installers, version managers and IDEs put JDKs. */
function candidates(): string[] {
  const home = os.homedir()
  // The person's variables, not just the trimmed set Orca hands the worker (see hostEnv.ts).
  const env = (name: string) => userEnv(name).trim()
  const list: string[] = []
  for (const name of ['JAVA_HOME', 'JDK_HOME']) if (env(name)) list.push(env(name))
  // JAVA_HOME_17_X64 style variables (GitHub runners, some installers).
  for (const [name, value] of Object.entries(process.env)) if (/^JAVA_HOME_\d+/.test(name) && value) list.push(value)
  list.push(...registryJdks(), ...pathJdks())
  // JDKs this plugin downloaded for projects (jdkDownload.ts).
  list.push(...downloadedJdkHomes())
  const managers = [
    path.join(home, '.jdks'), // IntelliJ
    path.join(home, '.sdkman', 'candidates', 'java'),
    path.join(home, '.asdf', 'installs', 'java'),
    path.join(env('XDG_DATA_HOME') || path.join(home, '.local', 'share'), 'mise', 'installs', 'java'),
    path.join(home, '.local', 'share', 'rtx', 'installs', 'java'),
    path.join(home, '.jabba', 'jdk'),
    path.join(home, '.gradle', 'jdks'),
    path.join(env('GRADLE_USER_HOME') || path.join(home, '.gradle'), 'jdks'),
    path.join(home, '.m2', 'jdks'),
    path.join(home, '.local', 'share', 'jdtls'), // scripts/install-jdtls.ps1
  ]
  if (WINDOWS) {
    const programs = [env('ProgramFiles'), env('ProgramFiles(x86)'), env('ProgramW6432'), env('LOCALAPPDATA') && path.join(env('LOCALAPPDATA'), 'Programs')].filter(Boolean)
    const vendors = ['Java', 'Eclipse Adoptium', 'Eclipse Foundation', 'AdoptOpenJDK', 'Amazon Corretto', 'Microsoft', 'Zulu', 'Azul Systems\\Zulu', 'BellSoft', 'LibericaJDK', 'Semeru', 'IBM\\Semeru', 'RedHat', 'OpenJDK', 'ojdkbuild', 'SapMachine', 'GraalVM', 'Oracle\\Java']
    for (const base of programs) for (const vendor of vendors) managers.push(path.join(base, vendor))
    managers.push(path.join(home, 'scoop', 'apps'))
  } else if (process.platform === 'darwin') {
    managers.push('/Library/Java/JavaVirtualMachines', path.join(home, 'Library', 'Java', 'JavaVirtualMachines'))
    for (const brew of ['/opt/homebrew/opt', '/usr/local/opt']) {
      for (const formula of children(brew)) if (/openjdk|temurin|corretto|zulu/.test(path.basename(formula))) list.push(path.join(formula, 'libexec', 'openjdk.jdk', 'Contents', 'Home'), formula)
    }
  } else {
    managers.push('/usr/lib/jvm', '/usr/lib64/jvm', '/usr/java', '/opt/java', '/opt/jdk', '/opt', '/usr/local/java', '/usr/local/lib/jvm')
    list.push('/usr/lib/jvm/default-java')
  }
  for (const dir of managers) {
    if (dir.endsWith(path.join('scoop', 'apps'))) {
      for (const app of children(dir)) if (/jdk|java|temurin|corretto|zulu/i.test(path.basename(app))) list.push(...homesIn(app))
      continue
    }
    list.push(...homesIn(dir))
    // sdkman/asdf: one more level for `<vendor>/<version>` layouts.
    for (const child of children(dir)) if (!readJdk(child)) list.push(...homesIn(child).slice(0, 20))
  }
  return list
}

/** Every distinct Java installation found, newest first. */
export function detectJdks(): Jdk[] {
  const seen = new Set<string>()
  const out: Jdk[] = []
  for (const candidate of candidates()) {
    let real: string
    try {
      real = realpathSync(candidate)
    } catch {
      continue
    }
    const key = WINDOWS || process.platform === 'darwin' ? real.toLowerCase() : real
    if (seen.has(key)) continue
    seen.add(key)
    const jdk = readJdk(real)
    if (jdk) out.push({ ...jdk, home: path.resolve(candidate) })
  }
  return out.sort((a, b) => b.major - a.major || compareVersions(b.version, a.version))
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.+_-]/).map((x) => parseInt(x, 10) || 0)
  const pb = b.split(/[.+_-]/).map((x) => parseInt(x, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d) return d
  }
  return 0
}

/** JDT's own shape (its `sources` would be a path to a source zip, so it is left out). */
export type RuntimeEntry = { name: string; path: string; default?: boolean }

/**
 * One JDK per execution environment for `java.configuration.runtimes`. Ones the person listed win;
 * among detected ones a JDK beats a JRE, attached sources beat none, then the newest update.
 */
export function buildRuntimes(configured: Jdk[], detected: Jdk[], preferred: Jdk | null): RuntimeEntry[] {
  const chosen = new Map<string, Jdk>()
  const score = (j: Jdk) => (j.compiler ? 2 : 0) + (j.sources ? 1 : 0)
  for (const jdk of configured) if (!chosen.has(jdk.name)) chosen.set(jdk.name, jdk)
  if (preferred && !configured.some((j) => j.name === preferred.name)) chosen.set(preferred.name, preferred)
  const locked = new Set(chosen.keys())
  for (const jdk of detected) {
    if (locked.has(jdk.name)) continue
    const current = chosen.get(jdk.name)
    if (!current || score(jdk) > score(current) || (score(jdk) === score(current) && compareVersions(jdk.version, current.version) > 0)) chosen.set(jdk.name, jdk)
  }
  return [...chosen.values()]
    .sort((a, b) => a.major - b.major)
    .map((j) => ({ name: j.name, path: j.home, ...(preferred && j.name === preferred.name ? { default: true } : {}) }))
}
