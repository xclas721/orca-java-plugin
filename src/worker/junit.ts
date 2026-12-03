// Reads what Eclipse's RemoteTestRunner (the JUnit 4 / 5 / 6 launcher JDT LS sets up) reports over
// its socket: the test tree, each test's start and end, failures with expected / actual and a trace.

import { messages, t } from '../i18n'

const M = messages({
  endedDuringTest: { en: 'The test process ended while this test was running', zh: '測試程式在這個測試執行中結束了' },
})

export type TestState = 'pending' | 'running' | 'passed' | 'failed' | 'errored' | 'skipped'

export type TestNode = {
  id: string
  /** As the runner names it: `method(demo.SomeTest)`, or a class name for a suite. */
  name: string
  /** JUnit 5 display name. */
  display: string
  suite: boolean
  parent: string | null
  state: TestState
  className?: string
  method?: string
  message?: string
  trace?: string
  expected?: string
  actual?: string
  durationMs?: number
}

export type TestSummary = { total: number; passed: number; failed: number; skipped: number; running: boolean; durationMs: number | null }

const IGNORED = '@Ignore: '
const ASSUMPTION = '@AssumptionFailure: '

/** Splits on commas that are not escaped with a backslash, and unescapes. */
function fields(text: string): string[] {
  const out: string[] = []
  let current = ''
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '\\' && i + 1 < text.length) current += text[++i]
    else if (c === ',') {
      out.push(current)
      current = ''
    } else current += c
  }
  out.push(current)
  return out
}

export class JUnitResults {
  readonly nodes = new Map<string, TestNode>()
  readonly order: string[] = []
  private pending = ''
  private collecting: 'trace' | 'expected' | 'actual' | null = null
  private collected: string[] = []
  private current: TestNode | null = null
  private readonly started = new Map<string, number>()
  private runtimeMs: number | null = null
  private finished = false
  onChange: () => void = () => {}
  /** After the run is over and every result is in. */
  onEnd: () => void = () => {}

  /** Raw socket text; lines may arrive split across chunks. */
  feed(text: string): void {
    this.pending += text
    const lines = this.pending.split(/\r?\n/)
    this.pending = lines.pop() ?? ''
    for (const line of lines) this.line(line)
    this.onChange()
  }

  /** The runner's connection closed. */
  end(): void {
    if (this.pending) this.line(this.pending)
    this.pending = ''
    this.finished = true
    // A test still "running" when the JVM went away did not finish.
    for (const node of this.nodes.values()) {
      if (node.state === 'running') {
        node.state = 'errored'
        node.message ??= t(M.endedDuringTest)
      }
    }
    this.onChange()
    this.onEnd()
  }

  private node(idAndName: string): TestNode {
    const comma = idAndName.indexOf(',')
    const id = (comma < 0 ? idAndName : idAndName.slice(0, comma)).trim()
    let name = comma < 0 ? '' : idAndName.slice(comma + 1).trim()
    for (const prefix of [IGNORED, ASSUMPTION]) if (name.startsWith(prefix)) name = name.slice(prefix.length)
    let node = this.nodes.get(id)
    if (!node) {
      // Not announced in the tree (dynamic tests, class-level errors).
      node = this.add(id, name, false, null, name)
    }
    return node
  }

  private add(id: string, name: string, suite: boolean, parent: string | null, display: string): TestNode {
    const m = /^(.*?)\((.+)\)$/.exec(name)
    const node: TestNode = { id, name, display: display || name, suite, parent, state: 'pending', ...(suite ? { className: name } : m ? { method: m[1], className: m[2] } : {}) }
    this.nodes.set(id, node)
    this.order.push(id)
    return node
  }

  private line(line: string): void {
    if (this.collecting) {
      const closing = this.collecting === 'trace' ? '%TRACEE' : this.collecting === 'expected' ? '%EXPECTE' : '%ACTUALE'
      if (line.startsWith(closing)) {
        const text = this.collected.join('\n')
        if (this.current) {
          if (this.collecting === 'trace') {
            this.current.trace = text
            this.current.message ??= text.split('\n')[0]?.trim()
          } else this.current[this.collecting] = text
        }
        this.collecting = null
        this.collected = []
      } else this.collected.push(line)
      return
    }
    if (line.startsWith('%TSTTREE')) {
      const [id, name, isSuite, , , parent, display] = fields(line.slice('%TSTTREE'.length))
      if (id && !this.nodes.has(id.trim())) this.add(id.trim(), name ?? '', isSuite === 'true', parent && parent !== '-1' ? parent : null, display ?? '')
    } else if (line.startsWith('%TESTS')) {
      const rest = line.slice('%TESTS'.length)
      const node = this.node(rest)
      this.current = node
      this.started.set(node.id, Date.now())
      node.state = rest.includes(IGNORED) ? 'skipped' : 'running'
    } else if (line.startsWith('%TESTE')) {
      const node = this.node(line.slice('%TESTE'.length))
      const start = this.started.get(node.id)
      if (start !== undefined) node.durationMs = Date.now() - start
      if (node.state === 'running') node.state = 'passed'
    } else if (line.startsWith('%FAILED') || line.startsWith('%ERROR')) {
      const failed = line.startsWith('%FAILED')
      const rest = line.slice(failed ? '%FAILED'.length : '%ERROR'.length)
      const node = this.node(rest)
      this.current = node
      node.state = rest.includes(ASSUMPTION) ? 'skipped' : failed ? 'failed' : 'errored'
    } else if (line.startsWith('%TRACES')) this.collecting = 'trace'
    else if (line.startsWith('%EXPECTS')) this.collecting = 'expected'
    else if (line.startsWith('%ACTUALS')) this.collecting = 'actual'
    else if (line.startsWith('%RUNTIME')) this.runtimeMs = Number(line.slice('%RUNTIME'.length).trim()) || null
  }

  /** Tests only (suites are containers). */
  summary(): TestSummary {
    let total = 0
    let passed = 0
    let failed = 0
    let skipped = 0
    for (const node of this.nodes.values()) {
      if (node.suite) continue
      total++
      if (node.state === 'passed') passed++
      else if (node.state === 'failed' || node.state === 'errored') failed++
      else if (node.state === 'skipped') skipped++
    }
    return { total, passed, failed, skipped, running: !this.finished, durationMs: this.runtimeMs }
  }

  list(): TestNode[] {
    return this.order.map((id) => this.nodes.get(id)!)
  }
}
