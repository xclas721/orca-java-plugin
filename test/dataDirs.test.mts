// Offline checks of cleaning up JDT LS workspaces (src/worker/dataDirs.ts).
// Run: npm test
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { markUsed, MARKER, pruneDataDirs, touchUsed, UNUSED_DAYS } from '../src/worker/dataDirs'

let failures = 0
const eq = (actual: unknown, expected: unknown, what: string) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) {
    failures++
    console.log(`  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`)
  }
}

const top = mkdtempSync(path.join(os.tmpdir(), 'orca-java-data-'))
try {
  const data = path.join(top, 'data')
  const project = path.join(top, 'project')
  mkdirSync(project, { recursive: true })
  const now = Date.now()
  const day = 24 * 60 * 60 * 1000
  const dir = (name: string) => path.join(data, name)

  await markUsed(dir('recent'), project, now - day)
  await markUsed(dir('gone'), path.join(top, 'removed-worktree'), now - day)
  await markUsed(dir('old'), project, now - (UNUSED_DAYS + 1) * day)
  await markUsed(dir('running'), path.join(top, 'removed-too'), now - (UNUSED_DAYS + 5) * day)
  // Written by an older version: no marker, judged by its last log.
  for (const [name, age] of [['legacy-recent', 2], ['legacy-old', UNUSED_DAYS + 3]] as const) {
    mkdirSync(path.join(dir(name), '.metadata'), { recursive: true })
    writeFileSync(path.join(dir(name), '.metadata', '.log'), 'x')
    const at = new Date(now - age * day)
    for (const p of [path.join(dir(name), '.metadata', '.log'), path.join(dir(name), '.metadata'), dir(name)]) utimesSync(p, at, at)
  }
  // A corrupt marker counts as missing.
  mkdirSync(dir('corrupt'), { recursive: true })
  writeFileSync(path.join(dir('corrupt'), MARKER), '{')

  const logs: string[] = []
  const deleted = (await pruneDataDirs(data, (d) => path.basename(d) === 'running', (l) => logs.push(l), now)).map((d) => path.basename(d)).sort()
  eq(deleted, ['gone', 'legacy-old', 'old'], 'deletes the gone, the long unused and old unmarked ones')
  eq(['recent', 'running', 'legacy-recent', 'corrupt'].every((n) => existsSync(dir(n))), true, 'keeps the recent, the running and recent unmarked ones')
  eq(logs, [], 'nothing logged when all goes well')
  await touchUsed(dir('recent'), project, now)
  eq(JSON.parse(readFileSync(path.join(dir('recent'), MARKER), 'utf8')).lastUsed, now, 'a running server refreshes its record')
  await touchUsed(dir('never-made'), project, now)
  eq(existsSync(dir('never-made')), false, 'refreshing never creates a workspace')
  eq(await pruneDataDirs(path.join(top, 'no-data-yet'), () => false, () => {}, now), [], 'no data folder yet: nothing to do')
} finally {
  rmSync(top, { recursive: true, force: true })
}

console.log(failures ? `${failures} failure(s)` : 'data dirs ok')
process.exit(failures ? 1 : 0)
