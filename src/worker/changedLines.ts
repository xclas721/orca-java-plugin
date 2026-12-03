// "Format only what I changed" on save (editor.formatOnSaveMode "modifications"): the
// lines of the text being saved that differ from the file in git's HEAD. git itself does the diff
// (both versions go to temporary files), so the result matches what `git diff` would show.

import { execFile } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

/** 0-based, inclusive lines of the new text. */
export type LineRange = { start: number; end: number }

/** The changed line ranges of the new side of a `git diff -U0`; pure deletions have none. */
export function hunkRanges(diff: string): LineRange[] {
  const out: LineRange[] = []
  for (const m of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(m[1])
    const count = m[2] === undefined ? 1 : Number(m[2])
    if (count > 0) out.push({ start: start - 1, end: start - 1 + count - 1 })
  }
  return out
}

/**
 * Runs git in `cwd` through `-C`, started from the temporary folder: on Windows a program is looked
 * up in the folder it starts in first, and a repository could carry its own git.exe.
 */
function git(args: string[], cwd: string, okCodes = [0], timeout = 1500): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', ['-C', cwd, ...args], { cwd: os.tmpdir(), maxBuffer: 32 * 1024 * 1024, timeout, windowsHide: true }, (error, stdout) => {
      const code = error ? ((error as NodeJS.ErrnoException & { code?: number | string }).code ?? 1) : 0
      if (error && !okCodes.includes(Number(code))) return reject(error)
      resolve(String(stdout))
    })
  })
}

/**
 * The lines of `text` (what is being saved to `file`) that differ from HEAD. `[]`: nothing changed;
 * `null`: unknown (no git, not in a repository, or the file is new to it), so the caller decides.
 */
export async function changedLines(file: string, text: string): Promise<LineRange[] | null> {
  let top: string
  let old: string
  try {
    top = (await git(['rev-parse', '--show-toplevel'], path.dirname(file))).trim()
    // git answers with the real path; the file's may go through a link (macOS: /var is
    // /private/var) or use short names (Windows: RUNNER~1), so both are made real first.
    top = await realpath(top)
    const relative = path.relative(top, await realpath(file)).split(path.sep).join('/')
    if (!relative || relative.startsWith('..')) return null
    old = await git(['show', `HEAD:${relative}`], top)
  } catch {
    return null
  }
  const dir = await mkdtemp(path.join(os.tmpdir(), 'orca-java-diff-'))
  try {
    const before = path.join(dir, 'before.java')
    const after = path.join(dir, 'after.java')
    await writeFile(before, old)
    await writeFile(after, text)
    // Exit code 1 means "they differ".
    const diff = await git(['diff', '--no-index', '--no-color', '--no-ext-diff', '-U0', '--ignore-cr-at-eol', before, after], dir, [0, 1])
    return hunkRanges(diff)
  } catch {
    return null
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

/** A .java file that differs from HEAD; `before` is null when git does not have it in HEAD. */
export type ChangedJavaFile = { path: string; relative: string; before: string | null; deleted: boolean }

/**
 * The .java files under `root` that differ from HEAD (modified, added, deleted or untracked), with their
 * HEAD text; null when `root` is not in a git repository (or git is missing).
 */
export async function changedJavaFiles(root: string, limit = 200): Promise<{ files: ChangedJavaFile[]; truncated: boolean } | null> {
  let top: string
  let status: string
  try {
    top = (await git(['rev-parse', '--show-toplevel'], root)).trim()
    status = await git(['-c', 'core.quotepath=off', 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames', '--', '.'], root, [0], 10_000)
  } catch {
    return null
  }
  const entries = status.split('\0').filter((e) => e.length > 3 && e.endsWith('.java'))
  const files: ChangedJavaFile[] = []
  for (const entry of entries.slice(0, limit)) {
    const code = entry.slice(0, 2)
    const relative = entry.slice(3)
    const before = code === '??' || code.includes('A') ? null : await git(['show', `HEAD:${relative}`], top, [0], 5000).catch(() => null)
    files.push({ path: path.join(top, ...relative.split('/')), relative, before, deleted: code.includes('D') })
  }
  return { files, truncated: entries.length > limit }
}
