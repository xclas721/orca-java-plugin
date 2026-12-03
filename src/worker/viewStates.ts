// Where each file was last looked at (cursor, scroll, folds: Monaco's view state), kept on disk
// for the most recent files, so a reopened tab goes back there.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const MAX_FILES = 300
const WRITE_DELAY_MS = 2000

export class ViewStates {
  private entries: Map<string, unknown> | null = null
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly file: string) {}

  private load(): Map<string, unknown> {
    if (this.entries) return this.entries
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8'))
      this.entries = new Map(Array.isArray(parsed) ? parsed.filter((e) => Array.isArray(e) && typeof e[0] === 'string') : [])
    } catch {
      this.entries = new Map()
    }
    return this.entries
  }

  private static key(file: string): string {
    return path.resolve(file).toLowerCase()
  }

  get(file: string): unknown {
    return this.load().get(ViewStates.key(file)) ?? null
  }

  set(file: string, state: unknown): void {
    const entries = this.load()
    const key = ViewStates.key(file)
    // Most recent last, so the oldest go first.
    entries.delete(key)
    if (state !== null && JSON.stringify(state).length < 200_000) entries.set(key, state)
    while (entries.size > MAX_FILES) entries.delete(entries.keys().next().value!)
    this.timer ??= setTimeout(() => this.flush(), WRITE_DELAY_MS)
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (!this.entries) return
    try {
      mkdirSync(path.dirname(this.file), { recursive: true })
      writeFileSync(this.file, JSON.stringify([...this.entries]))
    } catch {
      // Not worth failing over.
    }
  }
}
