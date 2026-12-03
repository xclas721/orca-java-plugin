// A Debug Adapter Protocol client over TCP, for the java-debug adapter JDT LS starts
// (`vscode.java.startDebugSession` answers with its port). Same framing as LSP.

import net from 'node:net'
import { messages, t } from '../i18n'

const M = messages({
  sessionEnded: { en: 'The debug session ended', zh: '偵錯工作階段已結束' },
  timedOut: { en: '{0} timed out', zh: '{0} 逾時' },
  failed: { en: '{0} failed', zh: '{0} 失敗' },
})

type Pending = { resolve: (body: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }

export class DapClient {
  private socket: net.Socket | null = null
  private buffer = Buffer.alloc(0)
  private seq = 1
  private readonly pending = new Map<number, Pending>()
  private closed = false
  onEvent: (event: string, body: any) => void = () => {}
  /** Requests from the adapter (`runInTerminal`...); the answer is the response body. */
  onRequest: (command: string, args: any) => unknown = () => {
    throw new Error('not supported')
  }
  onClose: () => void = () => {}

  constructor(
    private readonly port: number,
    private readonly log: (line: string) => void,
  ) {}

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: '127.0.0.1', port: this.port })
      this.socket = socket
      socket.once('connect', resolve)
      socket.once('error', reject)
      socket.on('data', (chunk) => this.read(typeof chunk === 'string' ? Buffer.from(chunk) : chunk))
      socket.on('error', (error) => this.log(`[dap] ${error.message}`))
      socket.on('close', () => this.finish())
    })
  }

  private finish(): void {
    if (this.closed) return
    this.closed = true
    for (const [, waiting] of this.pending) {
      clearTimeout(waiting.timer)
      waiting.reject(new Error(t(M.sessionEnded)))
    }
    this.pending.clear()
    this.onClose()
  }

  private read(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk])
    for (;;) {
      const headerEnd = this.buffer.indexOf('\r\n\r\n')
      if (headerEnd < 0) return
      const length = Number(/Content-Length:\s*(\d+)/i.exec(this.buffer.subarray(0, headerEnd).toString('ascii'))?.[1])
      if (!Number.isFinite(length)) {
        this.buffer = this.buffer.subarray(headerEnd + 4)
        continue
      }
      const end = headerEnd + 4 + length
      if (this.buffer.length < end) return
      const text = this.buffer.subarray(headerEnd + 4, end).toString('utf8')
      this.buffer = this.buffer.subarray(end)
      let message: any
      try {
        message = JSON.parse(text)
      } catch {
        continue
      }
      this.dispatch(message)
    }
  }

  private dispatch(message: any): void {
    if (message.type === 'response') {
      const waiting = this.pending.get(message.request_seq)
      if (!waiting) return
      this.pending.delete(message.request_seq)
      clearTimeout(waiting.timer)
      if (message.success) waiting.resolve(message.body ?? {})
      else waiting.reject(new Error(String(message.body?.error?.format ?? message.message ?? t(M.failed, message.command))))
    } else if (message.type === 'event') {
      try {
        this.onEvent(String(message.event), message.body ?? {})
      } catch (error) {
        this.log(`[dap] event ${message.event}: ${(error as Error).message}`)
      }
    } else if (message.type === 'request') {
      void Promise.resolve()
        .then(() => this.onRequest(String(message.command), message.arguments ?? {}))
        .then(
          (body) => this.write({ type: 'response', request_seq: message.seq, command: message.command, success: true, body: body ?? {} }),
          (error) => this.write({ type: 'response', request_seq: message.seq, command: message.command, success: false, message: String(error?.message ?? error) }),
        )
    }
  }

  private write(message: Record<string, unknown>): void {
    if (this.closed || !this.socket) return
    const body = Buffer.from(JSON.stringify({ seq: this.seq++, ...message }), 'utf8')
    this.socket.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii'), body]))
  }

  request(command: string, args: unknown = {}, timeoutMs = 30_000): Promise<any> {
    return new Promise((resolve, reject) => {
      if (this.closed || !this.socket) return reject(new Error(t(M.sessionEnded)))
      const seq = this.seq
      const timer = setTimeout(() => {
        this.pending.delete(seq)
        reject(new Error(t(M.timedOut, command)))
      }, timeoutMs)
      this.pending.set(seq, { resolve, reject, timer })
      this.write({ type: 'request', command, arguments: args })
    })
  }

  get ended(): boolean {
    return this.closed
  }

  close(): void {
    this.socket?.destroy()
    this.finish()
  }
}
