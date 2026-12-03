// "Passes here, fails on CI": what the project's CI runs, read from its configuration, so the editor
// can say when this machine's JDK is not one CI uses and run CI's own Maven / Gradle command.
// GitHub Actions workflows and .gitlab-ci.yml, read line by line (no YAML library): the JDK versions
// (setup-java's java-version, a matrix of them, a version file, or a GitLab image tag) and the
// commands that run Maven or Gradle.

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { validGoals } from './buildTool'

export type CiCommand = { tool: 'maven' | 'gradle'; goals: string }
export type CiConfig = { file: string; java: string[]; commands: CiCommand[] }

const PROGRAM = /^(?:\.\/|\.\\)?(mvnw(?:\.cmd)?|mvn|gradlew(?:\.bat)?|gradle)(?=\s|$)/

/** The Maven / Gradle commands in some shell lines (`a && b`, `;` and line continuations too). */
export function buildCommandsIn(script: string): CiCommand[] {
  const out: CiCommand[] = []
  const joined = script.replace(/\\\r?\n\s*/g, ' ')
  for (const line of joined.split(/\r?\n/)) {
    for (const raw of line.split(/&&|;|\|\|/)) {
      const part = raw.trim().replace(/^(?:xvfb-run(?:\s+-a)?|time|sudo|env(?:\s+\w+=\S+)*)\s+/, '')
      const m = PROGRAM.exec(part)
      if (!m) continue
      const goals = part.slice(m[0].length).trim().replace(/\s+/g, ' ')
      // Read from a file anyone could have written: only plain words and flags (no quotes, history
      // expansion, variables or globs), since the command is typed into an interactive shell.
      if (goals && validGoals(goals) && !/[!%'"\\*~^]/.test(goals)) out.push({ tool: m[1].startsWith('mvn') ? 'maven' : 'gradle', goals })
    }
  }
  return out
}

const unquote = (value: string) => value.trim().replace(/^['"]|['"]$/g, '')
/** `[17, '21']` or `17` as a list of versions. */
const inlineList = (value: string): string[] =>
  value.trim().startsWith('[')
    ? value
        .trim()
        .replace(/^\[|\]$/g, '')
        .split(',')
        .map(unquote)
        .filter(Boolean)
    : [unquote(value)].filter(Boolean)

const indentOf = (line: string) => line.length - line.trimStart().length

/** The values of a YAML key at any depth: inline (`key: [a, b]`, `key: a`) or a block list below it. */
function valuesOf(lines: string[], key: string): string[] {
  const out: string[] = []
  const re = new RegExp(`^(\\s*)(?:-\\s+)?${key.replace(/[-.]/g, '\\$&')}:\\s*(.*)$`)
  for (let i = 0; i < lines.length; i++) {
    const m = re.exec(lines[i])
    if (!m) continue
    const value = m[2].replace(/\s+#.*$/, '')
    if (value.trim()) {
      out.push(...inlineList(value))
      continue
    }
    for (let j = i + 1; j < lines.length && (indentOf(lines[j]) > m[1].length || !lines[j].trim()); j++) {
      const item = /^\s*-\s+(.+)$/.exec(lines[j])
      if (item) out.push(unquote(item[1].replace(/\s+#.*$/, '')))
    }
  }
  return out
}

/** A GitHub Actions workflow: setup-java versions (matrix ones resolved) and the run: commands. */
export function parseGithubWorkflow(text: string, readFile: (relative: string) => string | null = () => null): { java: string[]; commands: CiCommand[] } {
  const lines = text.split(/\r?\n/)
  const java = new Set<string>()
  for (const value of valuesOf(lines, 'java-version')) {
    const matrix = /^\$\{\{\s*matrix\.([\w-]+)\s*\}\}$/.exec(value)
    if (matrix) for (const v of valuesOf(lines, matrix[1])) java.add(v)
    else if (!value.includes('${{')) java.add(value)
  }
  for (const file of valuesOf(lines, 'java-version-file')) {
    const version = readFile(file)?.trim().split(/\r?\n/)[0]?.replace(/^java\s+/, '')
    if (version) java.add(version)
  }
  // run: one line, or a block (`run: |`) of the lines indented below it.
  const commands: CiCommand[] = []
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)(?:-\s+)?run:\s*(.*)$/.exec(lines[i])
    if (!m) continue
    if (m[2].trim() && !/^[|>][-+]?\s*$/.test(m[2].trim())) {
      commands.push(...buildCommandsIn(unquote(m[2].replace(/\s+#.*$/, ''))))
      continue
    }
    const block: string[] = []
    for (let j = i + 1; j < lines.length && (indentOf(lines[j]) > m[1].length + (lines[i].trimStart().startsWith('-') ? 2 : 0) || !lines[j].trim()); j++) block.push(lines[j])
    commands.push(...buildCommandsIn(block.join('\n')))
  }
  return { java: [...java], commands }
}

/** .gitlab-ci.yml: the JDK in the images' tags, and the script: lines that run Maven or Gradle. */
export function parseGitlabCi(text: string): { java: string[]; commands: CiCommand[] } {
  const lines = text.split(/\r?\n/)
  const java = new Set<string>()
  for (const image of [...valuesOf(lines, 'image'), ...valuesOf(lines, 'name')]) {
    const m = /(?:temurin|jdk|openjdk|corretto|zulu|java)[-:]?(\d+)/i.exec(image)
    if (m && /maven|gradle|jdk|java|temurin|corretto|zulu/i.test(image)) java.add(m[1])
  }
  const commands: CiCommand[] = []
  for (const key of ['script', 'before_script']) for (const line of valuesOf(lines, key)) commands.push(...buildCommandsIn(line))
  return { java: [...java], commands }
}

/** The repository root at or above `start` (the folder with .git), or `start` when there is none. */
export function repositoryRoot(start: string): string {
  for (let dir = path.resolve(start), depth = 0; depth < 8; depth++) {
    if (existsSync(path.join(dir, '.git'))) return dir
    const up = path.dirname(dir)
    if (up === dir) break
    dir = up
  }
  return path.resolve(start)
}

/** The CI configurations of the repository `projectRoot` is in. */
export function readCiConfigs(projectRoot: string): CiConfig[] {
  const root = repositoryRoot(projectRoot)
  const read = (relative: string) => {
    try {
      return readFileSync(path.join(root, relative), 'utf8')
    } catch {
      return null
    }
  }
  const out: CiConfig[] = []
  const workflows = path.join(root, '.github', 'workflows')
  let names: string[] = []
  try {
    names = readdirSync(workflows).filter((n) => /\.ya?ml$/i.test(n)).sort()
  } catch {}
  for (const name of names.slice(0, 30)) {
    const relative = `.github/workflows/${name}`
    const text = read(relative)
    if (!text) continue
    const parsed = parseGithubWorkflow(text, read)
    if (parsed.java.length || parsed.commands.length) out.push({ file: relative, ...parsed })
  }
  const gitlab = read('.gitlab-ci.yml')
  if (gitlab) {
    const parsed = parseGitlabCi(gitlab)
    if (parsed.java.length || parsed.commands.length) out.push({ file: '.gitlab-ci.yml', ...parsed })
  }
  return out
}

/** The major version of a version string as CI configurations write it (`1.8`, `17`, `21.0.2`, `17-ea`). */
export function majorOf(version: string): number | null {
  const m = /^(\d+)(?:\.(\d+))?/.exec(version.trim())
  if (!m) return null
  return m[1] === '1' && m[2] ? Number(m[2]) : Number(m[1])
}
