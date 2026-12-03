import { APPLY_EDITS, BREAKPOINTS, DEBUG, RUN, RUN_OUTPUT, FILES_CHANGED, PROBLEMS, REVEAL, SAVE_ACTIONS, STATUS, type LspMessage } from '../protocol'

const SYNC = new Set(['textDocument/didOpen', 'textDocument/didChange', 'textDocument/didClose', 'textDocument/willSave', 'textDocument/didSave'])
const CUSTOM = new Set([STATUS, REVEAL, DEBUG, APPLY_EDITS, FILES_CHANGED, PROBLEMS, RUN, RUN_OUTPUT, BREAKPOINTS, SAVE_ACTIONS])

type Listener = (message: LspMessage) => void

/** Names this frame to the worker; Orca can give several editor frames the same panel id. */
export const CLIENT_ID = Math.random().toString(36).slice(2) + Date.now().toString(36)

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export type TransportStats = {
  requests: number
  totalMs: number
  lastMs: number
  lastMethod: string
  maxMs: number
  slowest: string
  batches: number
  polls: number
}

/**
 * IMessageTransport for monaco-editor's built-in LSP client, carried over Orca's plugin bridge:
 * outgoing messages are batched into `plugin.request('lsp')` calls (one in flight, so order is
 * kept); incoming ones arrive through a `plugin.request('poll')` long-poll.
 */
export class OrcaBridgeTransport {
  private listener: Listener | null = null
  private readonly backlog: LspMessage[] = []
  private readonly outbox: LspMessage[] = []
  private flushing = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private closed = false
  private readonly sentAt = new Map<string, { method: string; at: number }>()
  readonly stats: TransportStats = { requests: 0, totalMs: 0, lastMs: 0, lastMethod: '', maxMs: 0, slowest: '', batches: 0, polls: 0 }
  readonly state = {
    value: { state: 'open' as const },
    onChange: (_listener: unknown) => ({ dispose() {} }),
  }
  onCustom: (message: LspMessage) => void = () => {}
  onDetached: () => void = () => {}
  onStats: () => void = () => {}
  /** Runs before a response reaches the client, e.g. to create models its result points at. */
  beforeResponse: (method: string, message: LspMessage) => Promise<void> | void = () => {}

  constructor() {
    void this.pollLoop()
  }

  /** Lower-cased URI of the tab's own file: the only document synced to the server. */
  primary: string | null = null

  send(message: LspMessage): Promise<void> {
    // Monaco's client syncs every model, including read-only previews and library sources (which
    // can be large); the worker ignores those, so do not carry them over the bridge.
    if (this.primary && SYNC.has(message.method ?? '') && String(message.params?.textDocument?.uri ?? '').toLowerCase() !== this.primary) return Promise.resolve()
    if (message.method && message.id !== undefined && message.id !== null) {
      this.sentAt.set(String(message.id), { method: message.method, at: performance.now() })
    }
    this.outbox.push(message)
    // Typing produces a didChange per keystroke: hold them briefly so they travel together.
    // Anything else flushes right away, taking pending didChanges with it, in order.
    if (message.method === 'textDocument/didChange') {
      this.timer ??= setTimeout(() => this.flush(), 30)
    } else {
      void this.flush()
    }
    return Promise.resolve()
  }

  setListener(listener: Listener | undefined): void {
    this.listener = listener ?? null
    if (this.listener) for (const message of this.backlog.splice(0)) this.listener(message)
  }

  toString(): string {
    return 'orca-plugin-bridge'
  }

  dispose(): void {
    this.closed = true
  }

  private async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (this.flushing || !this.outbox.length) return
    this.flushing = true
    // Orca validates request input as strict JSON: drop the `undefined` fields the client leaves.
    const batch = JSON.parse(JSON.stringify(this.outbox.splice(0)))
    try {
      const result = (await orca.plugin.request('lsp', { client: CLIENT_ID, messages: batch } as any, { timeoutMs: 20_000 })) as { ok?: boolean }
      this.stats.batches++
      if (!result?.ok) this.onDetached()
    } catch (error) {
      console.error('[orca-java] send failed', error)
    } finally {
      this.flushing = false
      if (this.outbox.length) void this.flush()
    }
  }

  private async dispatch(message: LspMessage): Promise<void> {
    if (message.method && CUSTOM.has(message.method)) return this.onCustom(message)
    if (message.method === undefined && message.id !== undefined && message.id !== null) {
      const sent = this.sentAt.get(String(message.id))
      if (sent) {
        this.sentAt.delete(String(message.id))
        const ms = performance.now() - sent.at
        const stats = this.stats
        stats.requests++
        stats.totalMs += ms
        stats.lastMs = ms
        stats.lastMethod = sent.method
        if (ms > stats.maxMs) {
          stats.maxMs = ms
          stats.slowest = sent.method
        }
        this.onStats()
        try {
          await this.beforeResponse(sent.method, message)
        } catch (error) {
          console.warn('[orca-java] beforeResponse failed', error)
        }
      }
    }
    if (this.listener) this.listener(message)
    else this.backlog.push(message)
  }

  private async pollLoop(): Promise<void> {
    let backoff = 0
    while (!this.closed) {
      try {
        const result = (await orca.plugin.request('poll', { client: CLIENT_ID } as any, { timeoutMs: 60_000 })) as { messages: LspMessage[]; detached?: boolean }
        backoff = 0
        this.stats.polls++
        if (result.detached) {
          this.onDetached()
          await sleep(2000)
          continue
        }
        for (const message of result.messages) await this.dispatch(message)
      } catch (error) {
        backoff = Math.min(5000, backoff ? backoff * 2 : 250)
        console.warn('[orca-java] poll failed', error)
        await sleep(backoff)
      }
    }
  }
}
