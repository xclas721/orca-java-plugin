// Which folders the person trusts. Importing a Maven or Gradle project runs its build scripts
// (build.gradle, plugins a pom names), so a project the person has not trusted gets the syntax
// server only: no import, none of its own settings, and the bundled Lombok rather than its own.
// Decisions are kept per folder (an Orca workspace) and cover everything below it.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { inside, samePath } from './files'

export type Trust = 'trusted' | 'untrusted' | 'unknown'

type Decision = { folder: string; trusted: boolean }

export class TrustStore {
  constructor(private readonly file: string) {}

  // Read every time: several Orca windows (each with its own worker) share the file.
  private read(): Decision[] {
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as { folders?: unknown }
      if (!Array.isArray(parsed.folders)) return []
      return parsed.folders.filter((d): d is Decision => typeof d?.folder === 'string' && path.isAbsolute(d.folder) && typeof d?.trusted === 'boolean')
    } catch {
      return []
    }
  }

  /** The decision for `root`: that of the nearest folder at or above it that has one. */
  get(root: string): Trust {
    const nearest = this.read()
      .filter((d) => samePath(d.folder, root) || inside(d.folder, root))
      .sort((a, b) => b.folder.length - a.folder.length)[0]
    return nearest ? (nearest.trusted ? 'trusted' : 'untrusted') : 'unknown'
  }

  set(folder: string, trusted: boolean): void {
    const decisions = this.read().filter((d) => !samePath(d.folder, folder))
    decisions.push({ folder: path.resolve(folder), trusted })
    mkdirSync(path.dirname(this.file), { recursive: true })
    const temporary = `${this.file}.${process.pid}.tmp`
    writeFileSync(temporary, JSON.stringify({ folders: decisions }, null, 2) + '\n', { mode: 0o600 })
    renameSync(temporary, this.file)
  }
}
