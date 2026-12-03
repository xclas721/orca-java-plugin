// The `java.*` settings JDT LS runs with: the plugin's defaults, then the plugin settings, then the
// project's own `.vscode/settings.json` (teams that use vscode-java already share formatter
// profiles, import order and null analysis there).

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { messages, t } from '../i18n'

const M = messages({
  advancedEmpty: {
    en: '“Advanced Java settings (JSON)” has no java.* settings (for example {"java.format.settings.url": "eclipse-formatter.xml"})',
    zh: '「Advanced Java settings」裡沒有 java.* 設定（例如 {"java.format.settings.url": "eclipse-formatter.xml"}）',
  },
  advancedInvalid: { en: '“Advanced Java settings (JSON)” is not valid JSON: {0}', zh: '「Advanced Java settings」不是有效的 JSON：{0}' },
})

export type JavaOverrides = { java: Record<string, any> }

/** Plugin settings that map onto `java.*` (see orca-plugin.json). */
export type JavaPluginSettings = {
  formatterUrl?: string
  formatterProfile?: string
  nullAnalysis?: string
  importExclusions?: string
  mavenUserSettings?: string
  downloadSources?: boolean
  referencesCodeLens?: boolean
  implementationsCodeLens?: string
  inlayParameterNames?: string
  advancedSettings?: string
  organizeImportsOnSave?: boolean
}

const isObject = (value: unknown): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value)

/** Objects merge key by key; anything else (arrays included) is replaced. */
export function deepMerge<T extends Record<string, any>>(base: T, ...layers: Record<string, any>[]): T {
  const out: Record<string, any> = { ...base }
  for (const layer of layers) {
    for (const [key, value] of Object.entries(layer ?? {})) {
      out[key] = isObject(value) && isObject(out[key]) ? deepMerge(out[key], value) : isObject(value) ? deepMerge({}, value) : value
    }
  }
  return out as T
}

function setPath(target: Record<string, any>, dotted: string, value: unknown): void {
  const keys = dotted.split('.')
  let at = target
  for (const key of keys.slice(0, -1)) {
    if (!isObject(at[key])) at[key] = {}
    at = at[key]
  }
  const last = keys[keys.length - 1]
  at[last] = isObject(value) && isObject(at[last]) ? deepMerge(at[last], value) : value
}

/** JSON with comments and trailing commas, as VS Code writes its settings files. */
export function parseJsonc(text: string): unknown {
  let out = ''
  let inString = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inString) {
      out += c
      if (c === '\\') out += text[++i] ?? ''
      else if (c === '"') inString = false
    } else if (c === '"') {
      inString = true
      out += c
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++
      out += '\n'
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2)
      i = end < 0 ? text.length : end + 1
      out += ' '
    } else if (c === ',') {
      // Dropped when only whitespace and comments separate it from a closing bracket.
      let j = i + 1
      for (;;) {
        while (j < text.length && /\s/.test(text[j])) j++
        if (text[j] === '/' && text[j + 1] === '/') {
          while (j < text.length && text[j] !== '\n') j++
        } else if (text[j] === '/' && text[j + 1] === '*') {
          const end = text.indexOf('*/', j + 2)
          j = end < 0 ? text.length : end + 2
        } else break
      }
      if (text[j] !== '}' && text[j] !== ']') out += c
    } else out += c
  }
  return JSON.parse(out.replace(/^\uFEFF/, ''))
}

/**
 * Settings written VS Code's way (`"java.format.settings.url": ...`, or nested under `java`) as
 * one tree under `java`. `skip` says which dotted keys to leave out; they are reported in `skipped`.
 */
export function javaTree(source: unknown, skip: (key: string, value: unknown) => boolean = () => false): { tree: JavaOverrides; count: number; skipped: string[] } {
  const tree: JavaOverrides = { java: {} }
  const skipped: string[] = []
  let count = 0
  const visit = (prefix: string, value: unknown) => {
    if (!isObject(value)) {
      if (skip(prefix, value)) return void skipped.push(prefix)
      setPath(tree, prefix, value)
      count++
      return
    }
    for (const [key, item] of Object.entries(value)) visit(`${prefix}.${key}`, item)
  }
  if (isObject(source)) {
    for (const [key, value] of Object.entries(source)) {
      if (key === 'java') visit('java', value)
      else if (key.startsWith('java.')) visit(key, value)
    }
  }
  return { tree, count, skipped }
}

/**
 * What a project's own settings file may not set:
 * anything that names a program to run, or that belongs to this machine rather than the project.
 */
const PROJECT_RESTRICTED = [
  'java.home',
  'java.jdt.ls.',
  'java.server.',
  'java.configuration.runtimes',
  'java.configuration.maven.userSettings',
  'java.configuration.maven.globalSettings',
  'java.import.gradle.home',
  'java.import.gradle.java.home',
  'java.import.gradle.user.home',
  'java.import.gradle.jvmArguments',
  'java.import.gradle.arguments',
  'java.import.gradle.wrapper.',
  'java.import.gradle.version',
  'java.import.gradle.offline',
]
// A settings or formatter file the project points at on the web (`java.format.settings.url`,
// `java.settings.url`): fetching it would tell that server who opened the repository. Files in the
// project are fine.
const remoteUrl = (key: string, value: unknown) => /url$/i.test(key) && typeof value === 'string' && /^[a-z][\w+.-]+:\/\//i.test(value.trim()) && !/^file:/i.test(value.trim())
const restricted = (key: string, value?: unknown) => remoteUrl(key, value) || PROJECT_RESTRICTED.some((r) => (r.endsWith('.') ? key.startsWith(r) : key === r || key.startsWith(`${r}.`)))

export const PROJECT_SETTINGS_FILE = path.join('.vscode', 'settings.json')

export type ProjectJava = { tree: JavaOverrides; count: number; skipped: string[]; file: string | null; error?: string }

/** The `java.*` part of `<root>/.vscode/settings.json`; empty when there is none. */
export function readProjectJava(root: string): ProjectJava {
  const file = path.join(root, PROJECT_SETTINGS_FILE)
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return { tree: { java: {} }, count: 0, skipped: [], file: null }
  }
  try {
    return { ...javaTree(parseJsonc(text), restricted), file }
  } catch (error) {
    return { tree: { java: {} }, count: 0, skipped: [], file, error: (error as Error).message }
  }
}

/**
 * The project's `editor.formatOnSave` for Java (`[java]` wins over the general one), as VS Code
 * reads it from `.vscode/settings.json`; null when the project does not say.
 */
export function projectFormatOnSave(root: string): boolean | null {
  let parsed: Record<string, any>
  try {
    parsed = parseJsonc(readFileSync(path.join(root, PROJECT_SETTINGS_FILE), 'utf8')) as Record<string, any>
  } catch {
    return null
  }
  const java = parsed?.['[java]']
  if (isObject(java) && typeof java['editor.formatOnSave'] === 'boolean') return java['editor.formatOnSave']
  if (typeof parsed?.['editor.formatOnSave'] === 'boolean') return parsed['editor.formatOnSave']
  return null
}

export type FormatOnSaveMode = 'file' | 'modifications' | 'modificationsIfAvailable'
const MODES: FormatOnSaveMode[] = ['file', 'modifications', 'modificationsIfAvailable']

/** The project's `editor.formatOnSaveMode` for Java, like projectFormatOnSave; null when the project does not say. */
export function projectFormatOnSaveMode(root: string): FormatOnSaveMode | null {
  let parsed: Record<string, any>
  try {
    parsed = parseJsonc(readFileSync(path.join(root, PROJECT_SETTINGS_FILE), 'utf8')) as Record<string, any>
  } catch {
    return null
  }
  const java = parsed?.['[java]']
  const value = isObject(java) && typeof java['editor.formatOnSaveMode'] === 'string' ? java['editor.formatOnSaveMode'] : parsed?.['editor.formatOnSaveMode']
  return MODES.includes(value) ? value : null
}

const lines = (text: string | undefined) =>
  (text ?? '')
    .split(/\r?\n|;/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))

const oneOf = <T extends string>(value: string | undefined, allowed: readonly T[]): T | null => (allowed as readonly string[]).includes(value?.trim() ?? '') ? (value!.trim() as T) : null

/** The plugin settings as a `java` tree; problems (bad JSON, unknown values) go to `warnings`. */
export function userJava(settings: JavaPluginSettings, defaultExclusions: string[], warnings: string[]): JavaOverrides {
  const tree: JavaOverrides = { java: {} }
  const url = settings.formatterUrl?.trim()
  if (url) setPath(tree, 'java.format.settings.url', url)
  const profile = settings.formatterProfile?.trim()
  if (profile) setPath(tree, 'java.format.settings.profile', profile)
  const nulls = oneOf(settings.nullAnalysis, ['disabled', 'automatic'] as const)
  if (nulls) setPath(tree, 'java.compile.nullAnalysis.mode', nulls)
  const exclusions = lines(settings.importExclusions)
  if (exclusions.length) setPath(tree, 'java.import.exclusions', [...defaultExclusions, ...exclusions])
  const mavenSettings = settings.mavenUserSettings?.trim()
  if (mavenSettings) setPath(tree, 'java.configuration.maven.userSettings', mavenSettings)
  if (typeof settings.downloadSources === 'boolean') {
    setPath(tree, 'java.maven.downloadSources', settings.downloadSources)
    setPath(tree, 'java.eclipse.downloadSources', settings.downloadSources)
  }
  if (typeof settings.referencesCodeLens === 'boolean') setPath(tree, 'java.referencesCodeLens.enabled', settings.referencesCodeLens)
  const implementations = oneOf(settings.implementationsCodeLens, ['none', 'types', 'methods', 'all'] as const)
  if (implementations) {
    setPath(tree, 'java.implementationCodeLens', implementations)
    // The older boolean some JDT LS versions still read.
    setPath(tree, 'java.implementationsCodeLens.enabled', implementations !== 'none')
  }
  const inlay = oneOf(settings.inlayParameterNames, ['none', 'literals', 'all'] as const)
  if (inlay) setPath(tree, 'java.inlayHints.parameterNames.enabled', inlay)
  if (settings.organizeImportsOnSave === true) setPath(tree, 'java.saveActions.organizeImports', true)
  const advanced = settings.advancedSettings?.trim()
  if (advanced) {
    try {
      const parsed = javaTree(parseJsonc(advanced), (key) => key === 'java.home')
      if (!parsed.count) warnings.push(t(M.advancedEmpty))
      return deepMerge(tree, parsed.tree)
    } catch (error) {
      warnings.push(t(M.advancedInvalid, (error as Error).message))
    }
  }
  return tree
}

/** `-Dfoo=bar "-Dpath=C:\\with space"` as separate arguments. */
export function splitArgs(text: string | undefined): string[] {
  const tokens = (text ?? '').match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? []
  // Quotes group words, also inside one argument: -Dname="some value".
  return tokens.map((token) => token.replace(/"([^"]*)"|'([^']*)'/g, (_m, a?: string, b?: string) => a ?? b ?? ''))
}
