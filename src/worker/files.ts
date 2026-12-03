import { existsSync } from 'node:fs'
import { readdir, readFile, realpath } from 'node:fs/promises'
import path from 'node:path'

// Orca's custom-editor document carries no file path (stablyai/orca#46738), so the worker works out
// which file an editor shows from its text: the Java package and type names give the expected
// `<package path>/<Type>.java` suffix, and an exact content match breaks ties.

const SKIP = new Set(['.git', '.hg', '.svn', 'node_modules', 'target', 'build', 'out', 'dist', 'bin', '.gradle', '.idea', '.vscode', '.settings', '.metadata'])
const MAX_FILES = 200_000
const INDEX_TTL_MS = 60_000

const indexes = new Map<string, { files: string[]; at: number }>()

async function walk(root: string): Promise<string[]> {
  const files: string[] = []
  const stack = [root]
  while (stack.length && files.length < MAX_FILES) {
    const dir = stack.pop()!
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!SKIP.has(entry.name)) stack.push(path.join(dir, entry.name))
      } else if (entry.isFile() && entry.name.endsWith('.java')) {
        files.push(path.join(dir, entry.name))
      }
    }
  }
  return files
}

async function javaFiles(root: string, fresh: boolean): Promise<string[]> {
  const cached = indexes.get(root)
  if (!fresh && cached && Date.now() - cached.at < INDEX_TTL_MS) return cached.files
  const files = await walk(root)
  indexes.set(root, { files, at: Date.now() })
  return files
}

/** Package and top-level type names of a Java source. */
export function sourceIdentity(text: string): { packageName: string; names: string[] } {
  const clean = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '')
  const packageName = /^\s*package\s+([\w.]+)\s*;/m.exec(clean)?.[1] ?? ''
  const names = [
    ...clean.matchAll(
      /^\s*(?:@[\w.]+(?:\([^)]*\))?\s*)*(?:(?:public|protected|private|abstract|final|sealed|non-sealed|static|strictfp)\s+)*(?:class|interface|enum|record|@interface)\s+([\w$]+)/gm,
    ),
  ].map((match) => match[1])
  return { packageName, names }
}

const normalize = (text: string) => text.replace(/\r\n/g, '\n')

/** Files under `root` that `text` most likely is, best first. */
export async function identify(root: string, text: string): Promise<string[]> {
  const { packageName, names } = sourceIdentity(text)
  if (!names.length) return []
  const packagePath = packageName ? packageName.split('.').join('/') + '/' : ''
  const suffixes = names.map((name) => `/${packagePath}${name}.java`.toLowerCase())
  const pick = (files: string[]) =>
    files.filter((file) => {
      const posix = file.split(path.sep).join('/').toLowerCase()
      return suffixes.some((suffix) => posix.endsWith(suffix))
    })
  let matches = pick(await javaFiles(root, false))
  if (!matches.length) matches = pick(await javaFiles(root, true))
  if (matches.length <= 1) return Promise.all(matches.map((file) => realpath(file)))
  const wanted = normalize(text)
  const exact: string[] = []
  const others: string[] = []
  for (const file of matches) {
    const content = await readFile(file, 'utf8').catch(() => null)
    ;(content !== null && normalize(content) === wanted ? exact : others).push(await realpath(file))
  }
  return [...exact, ...others]
}

const fold = (p: string) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p))

export function samePath(a: string, b: string): boolean {
  return fold(a) === fold(b)
}

/** `file` is strictly below `root` (case-insensitive on Windows). */
export function inside(root: string, file: string): boolean {
  const relative = path.relative(fold(root), fold(file))
  return !!relative && !relative.startsWith('..') && !path.isAbsolute(relative)
}

const BUILD_FILES = ['pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts']

/** The outermost folder between `file` and `workspaceRoot` that has a Maven/Gradle build file. */
export function projectRoot(file: string, workspaceRoot: string): string {
  let current = path.dirname(file)
  let result: string | null = null
  for (;;) {
    if (BUILD_FILES.some((name) => existsSync(path.join(current, name)))) result = current
    if (samePath(current, workspaceRoot) || !inside(workspaceRoot, current)) break
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return result ?? workspaceRoot
}
