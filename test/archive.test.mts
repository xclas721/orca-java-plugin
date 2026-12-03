// Offline checks of the tar.gz extraction (src/worker/archive.ts): links stay inside the target folder.
// Run: npm test
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { extractTarGz } from '../src/worker/archive'

let failures = 0
const eq = (actual: unknown, expected: unknown, what: string) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) {
    failures++
    console.log(`  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`)
  }
}

type Entry = { name: string; type: 'file' | 'dir' | 'symlink' | 'hardlink'; data?: string; link?: string }

/** A minimal ustar archive, gzipped. */
function tarGz(entries: Entry[]): Buffer {
  const blocks: Buffer[] = []
  for (const e of entries) {
    const header = Buffer.alloc(512)
    const data = Buffer.from(e.data ?? '')
    const put = (text: string, at: number, length: number) => header.write(text, at, length, 'utf8')
    put(e.name, 0, 100)
    put(e.type === 'dir' ? '0000755\0' : '0000644\0', 100, 8)
    put('0000000\0', 108, 8)
    put('0000000\0', 116, 8)
    put(`${(e.type === 'file' ? data.length : 0).toString(8).padStart(11, '0')}\0`, 124, 12)
    put('00000000000\0', 136, 12)
    put({ file: '0', hardlink: '1', symlink: '2', dir: '5' }[e.type], 156, 1)
    if (e.link) put(e.link, 157, 100)
    put('ustar\0', 257, 6)
    put('00', 263, 2)
    header.fill(' ', 148, 156)
    let sum = 0
    for (const byte of header) sum += byte
    put(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8)
    blocks.push(header)
    if (e.type === 'file') blocks.push(data, Buffer.alloc((512 - (data.length % 512)) % 512))
  }
  blocks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(blocks))
}

const dir = mkdtempSync(path.join(os.tmpdir(), 'orca-java-archive-'))
// Windows makes symbolic links only with developer mode or as an administrator; the extractor
// copies instead there, so the link checks below run where links can be made.
let links = true
try {
  symlinkSync('x', path.join(dir, 'probe'))
} catch {
  links = false
}
try {
  const good = path.join(dir, 'good.tar.gz')
  writeFileSync(good, tarGz([
    { name: 'jdk/', type: 'dir' },
    { name: 'jdk/bin/', type: 'dir' },
    { name: 'jdk/bin/java', type: 'file', data: 'java' },
    { name: 'jdk/bin/java2', type: 'symlink', link: 'java' },
    { name: 'jdk/bin/java3', type: 'hardlink', link: 'jdk/bin/java' },
  ]))
  await extractTarGz(good, path.join(dir, 'good'))
  eq(readFileSync(path.join(dir, 'good', 'jdk', 'bin', 'java3'), 'utf8'), 'java', 'a hard link inside the archive')
  if (links) eq(lstatSync(path.join(dir, 'good', 'jdk', 'bin', 'java2')).isSymbolicLink(), true, 'a symbolic link inside the archive')

  let refused = ''
  try {
    const out = path.join(dir, 'up', 'out')
    mkdirSync(out, { recursive: true })
    const evil = path.join(dir, 'up.tar.gz')
    writeFileSync(evil, tarGz([{ name: '../x', type: 'file', data: 'x' }]))
    await extractTarGz(evil, out)
  } catch (error) {
    refused = (error as Error).message
  }
  eq(refused.startsWith('unsafe'), true, 'a path with .. is refused')

  if (links) {
    // Each link alone points inside, but followed one after another they lead out: a/s is a,
    // so a/s/t/u is u at the top, and u points above the target folder.
    const out = path.join(dir, 'chain', 'out')
    mkdirSync(out, { recursive: true })
    const evil = path.join(dir, 'chain.tar.gz')
    writeFileSync(evil, tarGz([
      { name: 'a/', type: 'dir' },
      { name: 'x', type: 'file', data: 'x' },
      { name: 'a/s', type: 'symlink', link: '.' },
      { name: 'a/s/t', type: 'symlink', link: '..' },
      { name: 'a/s/t/u', type: 'symlink', link: '..' },
      { name: 'a/s/t/u/pwned', type: 'hardlink', link: 'x' },
    ]))
    let chain = ''
    try {
      await extractTarGz(evil, out)
    } catch (error) {
      chain = (error as Error).message
    }
    eq(chain.startsWith('unsafe'), true, 'links followed one after another may not lead out of the folder')
    eq(existsSync(path.join(dir, 'chain', 'pwned')), false, 'nothing written outside the folder')
  } else console.log('skip symbolic link checks: this system does not let this user make links')
} finally {
  rmSync(dir, { recursive: true, force: true })
}

console.log(failures ? `${failures} failure(s)` : 'archive ok')
process.exit(failures ? 1 : 0)
