// Text a person copies to hand to an agent: where some code is, the compile problems, the failed
// tests. Plain text an agent reads well: workspace-relative paths in `path:line:column` form (what
// agents and terminals link), one problem per line, stack traces without the test framework's own
// frames. Always English, like the compiler's and the JVM's messages it carries.

export type AgentSeverity = 'error' | 'warning' | 'info' | 'hint'

export type AgentProblem = {
  /** 1-based. */
  line: number
  column: number
  severity: AgentSeverity
  message: string
  code?: string
  /** The source line, when known. */
  text?: string
}

export type AgentProblemFile = { path: string; problems: AgentProblem[] }

const ORDER: Record<AgentSeverity, number> = { error: 0, warning: 1, info: 2, hint: 3 }
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

/** Counts as `2 errors, 1 warning`; info and hints are left out of the count. */
function counts(problems: AgentProblem[]): string {
  const errors = problems.filter((p) => p.severity === 'error').length
  const warnings = problems.filter((p) => p.severity === 'warning').length
  return [plural(errors, 'error'), plural(warnings, 'warning')].join(', ')
}

/**
 * The problems of some files, errors first. `max` caps the number listed (the rest are counted),
 * since a broken build can report thousands.
 */
export function problemsText(files: AgentProblemFile[], options: { scope?: string; max?: number; includeWarnings?: boolean } = {}): string {
  const max = options.max ?? 200
  const wanted = (p: AgentProblem) => options.includeWarnings !== false || p.severity === 'error'
  const all = files.flatMap((file) => file.problems.filter(wanted).map((problem) => ({ path: file.path, problem })))
  if (!all.length) return `No Java problems in ${options.scope ?? 'these files'}.`
  all.sort((a, b) => ORDER[a.problem.severity] - ORDER[b.problem.severity] || a.path.localeCompare(b.path) || a.problem.line - b.problem.line || a.problem.column - b.problem.column)
  const shown = all.slice(0, max)
  const lines = [`Java problems in ${options.scope ?? 'these files'} (${counts(all.map((a) => a.problem))}):`]
  for (const { path, problem } of shown) {
    const code = problem.code ? ` [${problem.code}]` : ''
    lines.push(`${path}:${problem.line}:${problem.column}: ${problem.severity}: ${problem.message.split('\n')[0]}${code}`)
    if (problem.text?.trim()) lines.push(`    ${problem.text.trim()}`)
  }
  if (all.length > shown.length) lines.push(`… and ${all.length - shown.length} more`)
  return lines.join('\n')
}

/**
 * Where some code is: `path:12` or `path:12-18`, with the symbol it is in
 * (`demo.Greeter#greet(String)`), and the code itself when some is selected.
 */
export function referenceText(options: { path: string; startLine: number; endLine?: number; symbol?: string; code?: string }): string {
  const lines = options.endLine && options.endLine !== options.startLine ? `${options.startLine}-${options.endLine}` : `${options.startLine}`
  const head = `${options.path}:${lines}${options.symbol ? ` (${options.symbol})` : ''}`
  if (!options.code?.trim()) return head
  // A fence longer than any backtick run inside the code.
  const longest = Math.max(2, ...[...options.code.matchAll(/`+/g)].map((m) => m[0].length))
  const fence = '`'.repeat(longest + 1)
  return `${head}\n${fence}java\n${options.code.replace(/\s+$/, '')}\n${fence}`
}

/** Symbol kinds of LSP that name a type. */
const TYPE_KINDS = new Set([5, 10, 11, 23]) // class, enum, interface, struct (records)

/**
 * `demo.Outer.Inner#method(String)` from the package and the document symbols from the outermost
 * to the innermost around the cursor. Fields and methods follow `#`; local things are left out.
 */
export function qualifiedName(pkg: string, path: { name: string; kind: number }[]): string {
  const types: string[] = []
  let member = ''
  for (const symbol of path) {
    // The package declaration (and modules) are not members.
    if (symbol.kind >= 2 && symbol.kind <= 4) continue
    if (TYPE_KINDS.has(symbol.kind) && !member) types.push(symbol.name)
    else if (!member) member = symbol.name
  }
  if (!types.length) return member
  const type = [pkg, ...types].filter(Boolean).join('.')
  return member ? `${type}#${member}` : type
}

/** The package a Java source declares. */
export function packageOf(source: string): string {
  return /^\s*package\s+([\w.]+)\s*;/m.exec(source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ''))?.[1] ?? ''
}

// Frames of the test framework, the IDE runner and reflection: noise for whoever fixes the test.
const FRAMEWORK = /^\s*at (org\.junit\.|junit\.framework\.|org\.opentest4j\.|org\.testng\.|org\.eclipse\.jdt\.internal\.junit|org\.apache\.maven\.surefire\.|jdk\.internal\.|sun\.reflect\.|java\.base\/jdk\.internal\.|java\.lang\.reflect\.|java\.base\/java\.lang\.reflect\.|java\.util\.ArrayList\.forEach|java\.base\/java\.util\.ArrayList\.forEach|java\.util\.stream\.|java\.base\/java\.util\.stream\.)/

/** A stack trace without framework frames; each run of them becomes one `… n framework frames`. */
export function trimTrace(trace: string): string {
  const out: string[] = []
  let hidden = 0
  const flush = () => {
    if (hidden) out.push(`\t… ${plural(hidden, 'framework frame')}`)
    hidden = 0
  }
  for (const line of trace.replace(/\s+$/, '').split(/\r?\n/)) {
    if (FRAMEWORK.test(line)) {
      hidden++
      continue
    }
    flush()
    out.push(line)
  }
  // Trailing framework frames say nothing: drop the count too.
  hidden = 0
  return out.join('\n')
}

export type AgentTest = {
  name: string
  className?: string
  method?: string
  state: string
  message?: string
  trace?: string
  expected?: string
  actual?: string
  /** Workspace-relative `path:line` of the test's own frame, when found. */
  location?: string
}

/** The failed tests of a run, with the summary line. */
export function testFailuresText(options: { title: string; summary: { total: number; passed: number; failed: number; skipped: number }; tests: AgentTest[] }): string {
  const s = options.summary
  const lines = [`Test run "${options.title}": ${plural(s.total, 'test')}, ${s.passed} passed, ${s.failed} failed, ${s.skipped} skipped.`]
  const failed = options.tests.filter((t) => t.state === 'failed' || t.state === 'errored')
  if (!failed.length) return lines.join('\n')
  for (const test of failed) {
    const who = test.className ? `${test.className}${test.method ? `#${test.method}` : ''}` : test.name
    lines.push('', `FAILED ${who}${test.location ? ` (${test.location})` : ''}`)
    if (test.expected !== undefined || test.actual !== undefined) lines.push(`expected: ${test.expected ?? ''}`, `actual:   ${test.actual ?? ''}`)
    const body = test.trace ? trimTrace(test.trace) : test.message ?? ''
    if (body) lines.push(body)
  }
  return lines.join('\n')
}

/** The last `maxLines` lines of some program output. */
export function outputText(output: string, maxLines = 300): string {
  const lines = output.replace(/\s+$/, '').split(/\r?\n/)
  if (lines.length <= maxLines) return lines.join('\n')
  return [`… ${lines.length - maxLines} earlier lines left out`, ...lines.slice(-maxLines)].join('\n')
}

/** For an agent's instructions file (CLAUDE.md, AGENTS.md): how to ask the language server. */
export function agentInstructionsText(command: string, usage: string): string {
  const quoted = command.includes('"') || !/\s/.test(command) ? command : `"${command}"`
  return [
    '## Java language server',
    '',
    `The Java language server in Orca answers questions about this code. Run \`${quoted} <command>\`:`,
    '',
    usage
      .split('\n')
      .slice(2)
      .map((line) => line.replace(/^  orca-java /, `  ${quoted} `))
      .join('\n'),
    '',
    'Use it instead of grep to find where something is declared, every place that uses or calls it, what type a name has,',
    'and whether the code compiles right now.',
    '- Before changing, renaming or deleting a method, field or type, list its uses with `references` (or `callers`).',
    '- After editing Java files, run `problems --errors` before building or running tests.',
    'Agents that Orca starts also have the same queries as MCP tools (java_definition, java_references, java_problems, ...).',
  ].join('\n')
}
