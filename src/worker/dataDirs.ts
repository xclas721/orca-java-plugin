// JDT LS keeps a workspace (index, build state) per project folder under <state>/data. Orca's
// worktrees come and go (an agent's task often gets one), so without cleaning these grow without
// end: each records its project folder and when it was last started, and the worker deletes the
// ones whose folder is gone or that nobody started for UNUSED_DAYS. They are caches: a project
// that comes back imports again.
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

export const MARKER = 'orca-java.json'
export const UNUSED_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000

/** Records that `dir` (a JDT LS workspace) belongs to `root` and is in use now. */
export async function markUsed(dir: string, root: string, now = Date.now()): Promise<void> {
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, MARKER), JSON.stringify({ root, lastUsed: now }))
}

/**
 * Refreshes the record of a workspace a server is running in, so that another worker (a second
 * Orca window) cleaning up never takes it for unused. Does nothing for a folder that is not there.
 */
export async function touchUsed(dir: string, root: string, now = Date.now()): Promise<void> {
  if (existsSync(path.join(dir, MARKER))) await writeFile(path.join(dir, MARKER), JSON.stringify({ root, lastUsed: now }))
}

/** When a workspace written before markers existed was last used: its newest log or metadata. */
async function lastWritten(dir: string): Promise<number> {
  let newest = 0
  for (const p of [dir, path.join(dir, '.metadata'), path.join(dir, '.metadata', '.log')]) {
    newest = Math.max(newest, (await stat(p).catch(() => null))?.mtimeMs ?? 0)
  }
  return newest
}

/**
 * Deletes the workspaces under `dataRoot` whose project folder no longer exists or that were not
 * used for UNUSED_DAYS, skipping those `inUse` reports (asked again right before each delete, so a
 * server starting meanwhile keeps its own). Returns the folders deleted.
 */
export async function pruneDataDirs(dataRoot: string, inUse: (dir: string) => boolean, log: (line: string) => void, now = Date.now()): Promise<string[]> {
  const entries = await readdir(dataRoot, { withFileTypes: true }).catch(() => [])
  const deleted: string[] = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const dir = path.join(dataRoot, entry.name)
    if (inUse(dir)) continue
    let root: string | null = null
    let lastUsed: number | null = null
    try {
      const marker = JSON.parse(await readFile(path.join(dir, MARKER), 'utf8'))
      if (typeof marker.root === 'string') root = marker.root
      if (typeof marker.lastUsed === 'number') lastUsed = marker.lastUsed
    } catch {
      // No marker: written by an older version.
    }
    const gone = root !== null && !existsSync(root)
    const stale = now - (lastUsed ?? (await lastWritten(dir))) > UNUSED_DAYS * DAY_MS
    if ((!gone && !stale) || inUse(dir)) continue
    try {
      await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
      deleted.push(dir)
    } catch (error) {
      log(`[worker] could not delete the unused JDT LS workspace ${dir}: ${(error as Error)?.message ?? error}`)
    }
  }
  return deleted
}
