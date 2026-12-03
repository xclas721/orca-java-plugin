import { spawn, type ChildProcess } from 'node:child_process'
import type { LspMessage } from '../protocol'

/** One Eclipse JDT LS child process speaking LSP over stdio (Content-Length framing). */
export class JdtlsProcess {
  private readonly proc: ChildProcess
  private chunks: Buffer[] = []
  private buffered = 0
  private exited = false
  onMessage: (message: LspMessage) => void = () => {}
  onExit: (code: number | null) => void = () => {}
  /** After onExit: for whoever waits for the process to be gone. */
  onExitSettled: () => void = () => {}

  constructor(command: string, args: string[], cwd: string, private readonly log: (line: string) => void) {
    this.proc = spawn(command, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    this.proc.stdout!.on('data', (data: Buffer) => this.onData(data))
    this.proc.stderr!.on('data', (data: Buffer) => {
      const text = String(data).trim()
      // JDK 24+ prints Unsafe / incubator warnings on every start; they are noise.
      if (text && !/^WARNING:/m.test(text)) log(`[jdtls stderr] ${text.slice(0, 800)}`)
    })
    this.proc.on('error', (error) => {
      log(`[jdtls] failed to start: ${error.message}`)
      this.finish(-1)
    })
    this.proc.on('exit', (code) => this.finish(code))
  }

  get alive(): boolean {
    return !this.exited
  }

  get pid(): number | undefined {
    return this.proc.pid
  }

  send(message: LspMessage): void {
    if (this.exited) return
    const body = Buffer.from(JSON.stringify(message), 'utf8')
    this.proc.stdin!.write(`Content-Length: ${body.length}\r\n\r\n`)
    this.proc.stdin!.write(body)
  }

  kill(): void {
    if (!this.exited) this.proc.kill()
  }

  private finish(code: number | null): void {
    if (this.exited) return
    this.exited = true
    try {
      this.onExit(code)
    } finally {
      this.onExitSettled()
    }
  }

  private onData(data: Buffer): void {
    this.chunks.push(data)
    this.buffered += data.length
    let buffer = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks, this.buffered)
    for (;;) {
      const headerEnd = buffer.indexOf('\r\n\r\n')
      if (headerEnd < 0) break
      const match = /Content-Length:\s*(\d+)/i.exec(buffer.subarray(0, headerEnd).toString('ascii'))
      if (!match) {
        buffer = buffer.subarray(headerEnd + 4)
        continue
      }
      const length = Number(match[1])
      const start = headerEnd + 4
      if (buffer.length < start + length) break
      const body = buffer.subarray(start, start + length).toString('utf8')
      buffer = buffer.subarray(start + length)
      try {
        this.onMessage(JSON.parse(body))
      } catch (error) {
        this.log(`[jdtls] unreadable message: ${(error as Error).message}`)
      }
    }
    this.chunks = buffer.length ? [buffer] : []
    this.buffered = buffer.length
  }
}
