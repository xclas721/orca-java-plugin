// Which Lombok to load into JDT LS for a project. Prefer the version the project
// builds with (so the editor and the build agree on what @Builder, @Locked... generate), found in the
// local Maven or Gradle cache, unless it is too old to patch this JDT LS: Lombok hooks into
// Eclipse's compiler, and a version older than the compiler it patches leaves annotations
// unprocessed (getters "missing") without any error. Then the bundled, newer Lombok is used.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { userEnv } from './hostEnv'
import { compareVersions } from './jdks'
import { messages, t } from '../i18n'

const M = messages({
  jarMissing: { en: 'The Lombok jar in the plugin settings was not found: {0}', zh: '找不到插件設定的 Lombok jar：{0}' },
  tooOld: {
    en: 'the project’s Lombok {0} is older than {1}, the oldest version this JDT LS supports',
    zh: '專案的 Lombok {0} 比這個 JDT LS 支援的最舊版本 {1} 還舊',
  },
  notCached: {
    en: 'the project’s Lombok {0} is not in the local Maven / Gradle cache yet',
    zh: '專案的 Lombok {0} 還沒下載到本機的 Maven / Gradle 快取',
  },
})

/**
 * Oldest Lombok verified with the bundled JDT LS 1.63.0 (`node test/upgrade.mjs --lombok-matrix` loads
 * every locally cached version). Re-run it on each JDT LS upgrade and raise this if older ones break.
 */
export const MIN_PROJECT_LOMBOK = '1.18.24'

export type LombokChoice = {
  jar: string | null
  version: string | null
  source: 'setting' | 'project' | 'bundled' | 'off'
  /** Why the project's own version was not used, for the runtime info view. */
  note?: string
}

const SKIP = new Set(['node_modules', '.git', 'target', 'build', 'out', 'bin', '.gradle', '.idea', '.vscode', '.settings', 'src'])
const BUILD_FILES = new Set(['pom.xml', 'build.gradle', 'build.gradle.kts', 'gradle.properties', 'libs.versions.toml', 'settings.gradle', 'settings.gradle.kts'])

/** Build files of the project and its modules (a few levels down), capped. */
function buildFiles(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string, depth: number) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (out.length >= 300) return
      if (entry.isFile() && BUILD_FILES.has(entry.name)) out.push(path.join(dir, entry.name))
      else if (entry.isDirectory() && depth < 4 && !SKIP.has(entry.name) && !entry.name.startsWith('.')) walk(path.join(dir, entry.name), depth + 1)
      else if (entry.isDirectory() && entry.name === 'gradle') walk(path.join(dir, entry.name), depth + 1)
    }
  }
  walk(root, 0)
  return out
}

const VERSION = /^\d+\.\d+(\.\d+)*([.-][\w.-]+)?$/

/** The Lombok versions a project's build files declare (property references resolved). */
export function declaredLombokVersions(root: string): string[] {
  const files = buildFiles(root).map((file) => ({ file, text: readSmall(file) }))
  const properties = new Map<string, string>()
  for (const { file, text } of files) {
    if (file.endsWith('pom.xml')) {
      for (const block of text.match(/<properties>[\s\S]*?<\/properties>/g) ?? []) {
        for (const m of block.matchAll(/<([\w.-]+)>\s*([^<\s]+)\s*<\/\1>/g)) properties.set(m[1], m[2])
      }
    } else if (file.endsWith('gradle.properties')) {
      for (const m of text.matchAll(/^\s*([\w.-]+)\s*[=:]\s*(\S+)\s*$/gm)) properties.set(m[1], m[2])
    } else if (file.endsWith('.toml')) {
      const versions = /\[versions\]([\s\S]*?)(\n\[|$)/.exec(text)?.[1] ?? ''
      for (const m of versions.matchAll(/^\s*([\w.-]+)\s*=\s*["']([^"']+)["']/gm)) properties.set(`toml:${m[1]}`, m[2])
    } else {
      for (const m of text.matchAll(/\b(?:val|def|var)?\s*([\w.]*lombok[\w.]*)\s*=\s*["']([^"']+)["']/gi)) properties.set(m[1], m[2])
      for (const m of text.matchAll(/(?:ext|extra)\s*\[\s*["']([\w.-]+)["']\s*\]\s*=\s*["']([^"']+)["']/g)) properties.set(m[1], m[2])
    }
  }
  const resolve = (value: string | undefined): string | null => {
    if (!value) return null
    const ref = /^\$\{([^}]+)\}$/.exec(value.trim())?.[1] ?? /^\$([\w.]+)$/.exec(value.trim())?.[1]
    const resolved = ref ? properties.get(ref) ?? properties.get(ref.replace(/^project\./, '')) : value.trim()
    return resolved && VERSION.test(resolved) ? resolved : null
  }
  const found = new Set<string>()
  const add = (value: string | undefined) => {
    const v = resolve(value)
    if (v) found.add(v)
  }
  for (const { file, text } of files) {
    if (file.endsWith('pom.xml')) {
      // <dependency> or <path> (annotationProcessorPaths) for org.projectlombok:lombok.
      for (const m of text.matchAll(/<(dependency|path)>([\s\S]*?)<\/\1>/g)) {
        const body = m[2]
        if (!/<groupId>\s*org\.projectlombok\s*<\/groupId>/.test(body) || !/<artifactId>\s*lombok\s*<\/artifactId>/.test(body)) continue
        add(/<version>\s*([^<]+?)\s*<\/version>/.exec(body)?.[1])
      }
    } else if (file.endsWith('.toml')) {
      for (const m of text.matchAll(/["']org\.projectlombok:lombok:([^"']+)["']/g)) add(m[1])
      for (const m of text.matchAll(/module\s*=\s*["']org\.projectlombok:lombok["'][^}\n]*version(?:\.ref)?\s*=\s*["']([^"']+)["']/g)) {
        add(properties.get(`toml:${m[1]}`) ?? m[1])
      }
      for (const m of text.matchAll(/group\s*=\s*["']org\.projectlombok["'][^}\n]*name\s*=\s*["']lombok["'][^}\n]*version(?:\.ref)?\s*=\s*["']([^"']+)["']/g)) {
        add(properties.get(`toml:${m[1]}`) ?? m[1])
      }
    } else if (/\.gradle(\.kts)?$/.test(file)) {
      for (const m of text.matchAll(/["']org\.projectlombok:lombok:([^"'@]+)["']/g)) add(m[1])
      for (const m of text.matchAll(/group\s*[:=]\s*["']org\.projectlombok["']\s*,\s*name\s*[:=]\s*["']lombok["']\s*,\s*version\s*[:=]\s*["']([^"']+)["']/g)) add(m[1])
      // io.freefair.lombok: lombok { version = "1.18.30" }  /  lombok.version.set("...")
      for (const m of text.matchAll(/lombok\s*\{[^}]*version\s*(?:=|\.set\()\s*["']([^"']+)["']/g)) add(m[1])
    }
  }
  // Spring Boot and others manage it through a `lombok.version` property alone.
  if (!found.size) add(properties.get('lombok.version') ?? properties.get('lombokVersion'))
  return [...found].sort(compareVersions)
}

function readSmall(file: string): string {
  try {
    return statSync(file).size > 2 * 1024 * 1024 ? '' : readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

/** Maven's local repository: settings.xml's <localRepository>, else ~/.m2/repository. */
function mavenRepository(): string {
  const fromOpts = /-Dmaven\.repo\.local=("[^"]+"|\S+)/.exec(userEnv('MAVEN_OPTS'))?.[1]
  if (fromOpts) return fromOpts.replace(/^"|"$/g, '')
  for (const settings of [path.join(os.homedir(), '.m2', 'settings.xml'), userEnv('M2_HOME') && path.join(userEnv('M2_HOME'), 'conf', 'settings.xml')]) {
    if (!settings) continue
    const local = /<localRepository>\s*([^<]+?)\s*<\/localRepository>/.exec(readSmall(settings))?.[1]
    if (local) return local.replace(/\$\{user\.home\}/g, os.homedir())
  }
  return path.join(os.homedir(), '.m2', 'repository')
}

/** `lombok-<version>.jar` in the local Maven repository or Gradle's cache, if downloaded. */
export function cachedLombokJar(version: string): string | null {
  const maven = path.join(mavenRepository(), 'org', 'projectlombok', 'lombok', version, `lombok-${version}.jar`)
  if (existsSync(maven)) return maven
  const gradle = path.join(userEnv('GRADLE_USER_HOME') || path.join(os.homedir(), '.gradle'), 'caches', 'modules-2', 'files-2.1', 'org.projectlombok', 'lombok', version)
  try {
    for (const hash of readdirSync(gradle)) {
      const jar = path.join(gradle, hash, `lombok-${version}.jar`)
      if (existsSync(jar)) return jar
    }
  } catch {}
  return null
}

/**
 * `setting`: the lombokJar setting ('' auto, 'off', or a jar path). `bundled`: the managed jar.
 * `useProject`: false for a project that is not trusted, whose build could have put any jar in the
 * Maven or Gradle cache under Lombok's name (it would run inside JDT LS).
 */
export function chooseLombok(root: string, setting: string, bundled: { jar: string; version: string } | null, useProject = true): LombokChoice {
  if (setting === 'off') return { jar: null, version: null, source: 'off' }
  if (setting) {
    if (!existsSync(setting)) throw new Error(t(M.jarMissing, setting))
    return { jar: setting, version: /lombok-([\d.]+[^/\\]*?)\.jar$/.exec(setting)?.[1] ?? null, source: 'setting' }
  }
  const fallback = (note?: string): LombokChoice => (bundled ? { jar: bundled.jar, version: bundled.version, source: 'bundled', ...(note ? { note } : {}) } : { jar: null, version: null, source: 'off', note })
  if (!useProject) return fallback()
  const declared = declaredLombokVersions(root)
  if (!declared.length) return fallback()
  const version = declared[declared.length - 1]
  if (compareVersions(version, MIN_PROJECT_LOMBOK) < 0) return fallback(t(M.tooOld, version, MIN_PROJECT_LOMBOK))
  const jar = cachedLombokJar(version)
  if (!jar) return fallback(t(M.notCached, version))
  return { jar, version, source: 'project' }
}
