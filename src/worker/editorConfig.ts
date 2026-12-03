// The project's .editorconfig (https://editorconfig.org): its indentation for a .java file, so this
// editor indents (and asks JDT LS to format) the way the rest of the team's editors do. Read from the
// file's folder upward until a file says `root = true`, or the workspace root; nearer files win.
// Applied: indent_style, indent_size and tab_width (the editor's indentation), and on save
// trim_trailing_whitespace and insert_final_newline = true.

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

export type Indentation = { insertSpaces?: boolean; tabSize?: number; indentSize?: number }

type Section = { glob: string; props: Record<string, string> }

/** The sections of an .editorconfig, and whether it is the root one. */
export function parseEditorConfig(text: string): { root: boolean; sections: Section[] } {
  let root = false
  const sections: Section[] = []
  let current: Section | null = null
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#') || line.startsWith(';')) continue
    const header = /^\[(.*)\]$/.exec(line)
    if (header) {
      current = { glob: header[1], props: {} }
      sections.push(current)
      continue
    }
    const eq = line.indexOf('=')
    if (eq < 0) continue
    const key = line.slice(0, eq).trim().toLowerCase()
    const value = line.slice(eq + 1).trim().toLowerCase()
    if (current) current.props[key] = value
    else if (key === 'root') root = value === 'true'
  }
  return { root, sections }
}

type GlobToken =
  | { kind: 'char'; ch: string }
  | { kind: 'one' }
  | { kind: 'star' }
  | { kind: 'globstar' }
  | { kind: 'class'; re: RegExp }
  | { kind: 'range'; lo: number; hi: number }

/** Brace alternatives multiply; a glob that would make more sequences than this matches nothing. */
const MAX_GLOB_SEQUENCES = 64
const MAX_GLOB_PATH = 4096

/**
 * The token sequences a glob stands for, braces expanded. null: a glob that cannot match anything
 * (an impossible character class, or too many alternatives).
 */
function globSequences(glob: string): GlobToken[][] | null {
  let sequences: GlobToken[][] = [[]]
  const add = (tokens: GlobToken[]) => sequences.forEach((s) => s.push(...tokens))
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === '*') {
      if (glob[i + 1] === '*') {
        add([{ kind: 'globstar' }])
        i++
      } else add([{ kind: 'star' }])
    } else if (c === '?') add([{ kind: 'one' }])
    else if (c === '{') {
      const close = glob.indexOf('}', i)
      if (close < 0) {
        add([{ kind: 'char', ch: c }])
        continue
      }
      const body = glob.slice(i + 1, close)
      i = close
      const range = /^(-?\d+)\.\.(-?\d+)$/.exec(body)
      if (range) {
        const [a, b] = [Number(range[1]), Number(range[2])]
        add([{ kind: 'range', lo: Math.min(a, b), hi: Math.max(a, b) }])
        continue
      }
      // Each alternative: literal text, where * stands for any name characters.
      const options = body.split(',').map((part) => [...part].map((ch): GlobToken => (ch === '*' ? { kind: 'star' } : { kind: 'char', ch })))
      if (sequences.length * options.length > MAX_GLOB_SEQUENCES) return null
      sequences = sequences.flatMap((s) => options.map((option) => [...s, ...option]))
    } else if (c === '[') {
      const close = glob.indexOf(']', i)
      if (close < 0) {
        add([{ kind: 'char', ch: c }])
        continue
      }
      try {
        add([{ kind: 'class', re: new RegExp(`^[${glob.slice(i + 1, close).replace(/^!/, '^').replace(/\\/g, '\\\\')}]$`) }])
      } catch {
        return null
      }
      i = close
    } else add([{ kind: 'char', ch: c }])
  }
  return sequences
}

/** Whether `tokens` match all of `text` from one of `starts`. Memoized, so the time stays linear in tokens × length. */
function matchSequence(tokens: GlobToken[], text: string, starts: number[]): boolean {
  const n = text.length
  const seen = new Set<number>()
  const go = (t: number, p: number): boolean => {
    for (;;) {
      if (t === tokens.length) return p === n
      const key = t * (n + 1) + p
      if (seen.has(key)) return false
      seen.add(key)
      const token = tokens[t]
      switch (token.kind) {
        case 'char':
          if (text[p] !== token.ch) return false
          t++, p++
          continue
        case 'one':
          if (p >= n || text[p] === '/') return false
          t++, p++
          continue
        case 'class':
          if (p >= n || !token.re.test(text[p])) return false
          t++, p++
          continue
        case 'star':
        case 'globstar':
          // Zero characters here, or one more (no '/' for a single star).
          if (go(t + 1, p)) return true
          if (p >= n || (token.kind === 'star' && text[p] === '/')) return false
          p++
          continue
        case 'range': {
          const digits = /^-?\d+/.exec(text.slice(p))?.[0] ?? ''
          for (let length = digits.length; length > 0; length--) {
            const value = Number(digits.slice(0, length))
            if (value >= token.lo && value <= token.hi && go(t + 1, p + length)) return true
          }
          return false
        }
      }
    }
  }
  return starts.some((start) => go(0, start))
}

/**
 * An EditorConfig glob as a matcher over a path relative to the file's folder. Matched without a
 * backtracking regular expression: the repository writes both the glob and the file names.
 */
export function globRegex(glob: string): { test(relative: string): boolean } {
  // Without a '/', the glob matches a file name in any folder below.
  const anchored = glob.includes('/')
  const sequences = globSequences(anchored ? glob.replace(/^\//, '') : glob)
  return {
    test(relative: string): boolean {
      if (!sequences || relative.length > MAX_GLOB_PATH) return false
      const starts = [0]
      if (!anchored) for (let i = 0; i < relative.length; i++) if (relative[i] === '/') starts.push(i + 1)
      return sequences.some((tokens) => matchSequence(tokens, relative, starts))
    },
  }
}

/** The properties .editorconfig files give `file`, looking no higher than `stopAt`. */
export function editorConfigProps(file: string, stopAt: string): Record<string, string> {
  const props: Record<string, string> = {}
  const top = path.resolve(stopAt).toLowerCase()
  // Nearest first; a property already set by a nearer file stays.
  for (let dir = path.dirname(path.resolve(file)); ; dir = path.dirname(dir)) {
    const config = path.join(dir, '.editorconfig')
    if (existsSync(config)) {
      let parsed: ReturnType<typeof parseEditorConfig> | null = null
      try {
        parsed = parseEditorConfig(readFileSync(config, 'utf8'))
      } catch {
        // Unreadable: as if it were not there.
      }
      if (parsed) {
        const relative = path.relative(dir, file).split(path.sep).join('/')
        // Later sections of one file win over earlier ones.
        const here: Record<string, string> = {}
        for (const section of parsed.sections) if (globRegex(section.glob).test(relative)) Object.assign(here, section.props)
        for (const [key, value] of Object.entries(here)) if (!(key in props)) props[key] = value
        if (parsed.root) break
      }
    }
    if (dir.toLowerCase() === top || path.dirname(dir) === dir) break
  }
  return props
}

/** The indentation .editorconfig files give `file`, looking no higher than `stopAt`. */
export function editorConfigIndentation(file: string, stopAt: string): Indentation {
  const props = editorConfigProps(file, stopAt)
  const out: Indentation = {}
  if (props.indent_style === 'space') out.insertSpaces = true
  else if (props.indent_style === 'tab') out.insertSpaces = false
  const tabWidth = Number(props.tab_width)
  const indentSize = props.indent_size === 'tab' ? NaN : Number(props.indent_size)
  if (Number.isInteger(indentSize) && indentSize > 0 && indentSize <= 16) out.indentSize = indentSize
  if (Number.isInteger(tabWidth) && tabWidth > 0 && tabWidth <= 16) out.tabSize = tabWidth
  // Per the spec, tab_width defaults to indent_size, and indent_size = tab means tab_width.
  else if (out.indentSize) out.tabSize = out.indentSize
  if (props.indent_size === 'tab' && out.tabSize) out.indentSize = out.tabSize
  return out
}

/**
 * The text as it should be saved under trim_trailing_whitespace / insert_final_newline = true. Safe for
 * Java: the compiler strips trailing spaces in text blocks too (only an escaped \s keeps one).
 */
function trimLineEnd(line: string): string {
  const cr = line.endsWith('\r') ? 1 : 0
  let end = line.length - cr
  while (end > 0 && (line[end - 1] === ' ' || line[end - 1] === '\t')) end--
  return end === line.length - cr ? line : line.slice(0, end) + (cr ? '\r' : '')
}

export function editorConfigWhitespace(text: string, props: Record<string, string>): string {
  let out = text
  // Line by line rather than one regular expression, which takes quadratic time on a long run of spaces.
  if (props.trim_trailing_whitespace === 'true') out = out.split('\n').map(trimLineEnd).join('\n')
  if (props.insert_final_newline === 'true' && out.length && !out.endsWith('\n')) out += out.includes('\r\n') ? '\r\n' : '\n'
  return out
}

/**
 * IntelliJ's shared code style (.idea/codeStyles/Project.xml): its Java indentation, when
 * codeStyleConfig.xml says the project uses it. IntelliJ writes only what differs from its defaults
 * (4 spaces), so a project style without Java indent options means those defaults.
 */
export function parseIntellijCodeStyle(projectXml: string, configXml: string): Indentation {
  if (!/<option\s+name="USE_PER_PROJECT_SETTINGS"\s+value="true"/.test(configXml)) return {}
  const java = /<codeStyleSettings\s+language="JAVA"\s*>([\s\S]*?)<\/codeStyleSettings>/.exec(projectXml)?.[1] ?? ''
  const indent = /<indentOptions\s*>([\s\S]*?)<\/indentOptions>/.exec(java)?.[1] ?? ''
  const option = (name: string) => new RegExp(`<option\\s+name="${name}"\\s+value="([^"]*)"`).exec(indent)?.[1]
  const size = (value: string | undefined, fallback: number) => {
    const n = Number(value)
    return Number.isInteger(n) && n > 0 && n <= 16 ? n : fallback
  }
  const indentSize = size(option('INDENT_SIZE'), 4)
  return { insertSpaces: option('USE_TAB_CHARACTER') !== 'true', indentSize, tabSize: size(option('TAB_SIZE'), option('USE_TAB_CHARACTER') === 'true' ? indentSize : 4) }
}

/** IntelliJ's project code style for `file`: the nearest .idea folder at or below `stopAt`. */
export function intellijIndentation(file: string, stopAt: string): Indentation {
  const top = path.resolve(stopAt).toLowerCase()
  for (let dir = path.dirname(path.resolve(file)); ; dir = path.dirname(dir)) {
    const styles = path.join(dir, '.idea', 'codeStyles')
    if (existsSync(path.join(styles, 'Project.xml'))) {
      try {
        return parseIntellijCodeStyle(readFileSync(path.join(styles, 'Project.xml'), 'utf8'), readFileSync(path.join(styles, 'codeStyleConfig.xml'), 'utf8'))
      } catch {
        return {}
      }
    }
    if (dir.toLowerCase() === top || path.dirname(dir) === dir) return {}
  }
}

/** The indentation for `file`: .editorconfig first, then IntelliJ's project code style. */
export function projectIndentation(file: string, stopAt: string): Indentation {
  const editorConfig = editorConfigIndentation(file, stopAt)
  if (editorConfig.insertSpaces !== undefined && editorConfig.indentSize !== undefined) return editorConfig
  return { ...intellijIndentation(file, stopAt), ...editorConfig }
}
