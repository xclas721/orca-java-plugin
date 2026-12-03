// Offline checks of "format only the changed lines" (src/worker/changedLines.ts): needs git on PATH.
// Run: npm test
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { changedLines, hunkRanges } from '../src/worker/changedLines'

let failures = 0
const eq = (actual: unknown, expected: unknown, what: string) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) {
    failures++
    console.log(`  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`)
  }
}

eq(hunkRanges('@@ -3 +3 @@\n-a\n+b\n@@ -10,2 +10,0 @@\n-x\n-y\n@@ -20,0 +19,3 @@\n+p\n+q\n+r\n'), [{ start: 2, end: 2 }, { start: 18, end: 20 }], 'hunks: a changed line, a pure deletion (none), three added lines')

const repo = mkdtempSync(path.join(os.tmpdir(), 'orca-java-git-'))
try {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' })
  git('init', '-q')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'test')
  git('config', 'core.autocrlf', 'false')
  const file = path.join(repo, 'src', 'A.java')
  const original = ['package a;', '', 'class A {', '  int x;', '  int y;', '}', ''].join('\n')
  execFileSync(process.execPath, ['-e', `require('fs').mkdirSync(${JSON.stringify(path.dirname(file))}, { recursive: true })`])
  writeFileSync(file, original)
  git('add', '.')
  git('commit', '-q', '-m', 'one')
  eq(await changedLines(file, original), [], 'unchanged: nothing to format')
  eq(await changedLines(file, original.replace('  int y;', '  int   y ;\n  int z;')), [{ start: 4, end: 5 }], 'an edited line and an added one')
  eq(await changedLines(file, original.replace(/\n/g, '\r\n')), [], 'only line endings differ: nothing')
  const fresh = path.join(repo, 'src', 'B.java')
  writeFileSync(fresh, 'class B {}\n')
  eq(await changedLines(fresh, 'class B {}\n'), null, 'a file git does not know yet: unknown')
  eq(await changedLines(path.join(os.tmpdir(), 'NotInRepo.java'), 'x'), null, 'outside a repository: unknown')
} finally {
  rmSync(repo, { recursive: true, force: true })
}

console.log(failures ? `${failures} failure(s)` : 'changed lines ok')
process.exit(failures ? 1 : 0)
