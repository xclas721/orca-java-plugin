// Offline checks of the Temurin download offer (src/worker/jdkDownload.ts).
// Run: npm test
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { adoptiumPlatform, adoptiumUrl, componentFromAdoptium, downloadedJdkHomes } from '../src/worker/jdkDownload'
import { javaLevel } from '../src/worker/projectTree'

let failures = 0
const eq = (actual: unknown, expected: unknown, what: string) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) {
    failures++
    console.log(`  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`)
  }
}
const throws = (fn: () => unknown, what: string) => {
  try {
    fn()
    eq('no error', 'an error', what)
  } catch {
    eq(true, true, what)
  }
}

eq([javaLevel('1.8'), javaLevel('17'), javaLevel('21.0.2'), javaLevel(''), javaLevel(undefined)], [8, 17, 21, undefined, undefined], 'Java levels')

eq(adoptiumPlatform('win32', 'x64'), { os: 'windows', arch: 'x64' }, 'Windows x64')
eq(adoptiumPlatform('darwin', 'arm64'), { os: 'mac', arch: 'aarch64' }, 'macOS Apple silicon')
eq(adoptiumPlatform('linux', 'arm64'), { os: 'linux', arch: 'aarch64' }, 'Linux ARM')
eq([adoptiumPlatform('win32', 'arm64'), adoptiumPlatform('freebsd', 'x64'), adoptiumPlatform('linux', 'ia32')], [null, null, null], 'platforms without a Temurin JDK')
eq(adoptiumUrl(17, { os: 'windows', arch: 'x64' }), 'https://api.adoptium.net/v3/assets/latest/17/hotspot?architecture=x64&image_type=jdk&os=windows&vendor=eclipse', 'API query')

const sha = 'a'.repeat(64)
const answer = (pkg: Record<string, unknown>, release = 'jdk-17.0.13+11') => [{ release_name: release, binary: { package: { name: 'OpenJDK17U-jdk_x64_windows_hotspot_17.0.13_11.zip', link: 'https://github.com/adoptium/temurin17-binaries/releases/download/x.zip', checksum: sha.toUpperCase(), size: 190_000_000, ...pkg } } }]
eq(
  componentFromAdoptium(answer({}), 17),
  { id: 'jdk-temurin-17.0.13+11', title: { en: 'Temurin 17.0.13+11', zh: 'Temurin 17.0.13+11' }, version: 'jdk-17.0.13+11', download: { url: 'https://github.com/adoptium/temurin17-binaries/releases/download/x.zip', sha256: sha, size: 190_000_000, format: 'zip' } },
  'a Windows zip, checksum lower-cased',
)
eq(componentFromAdoptium(answer({ name: 'OpenJDK21U-jdk_aarch64_mac_hotspot_21.0.5_11.tar.gz' }, 'jdk-21.0.5+11'), 21).download.format, 'tar.gz', 'a tar.gz')
eq(componentFromAdoptium(answer({}, 'jdk8u432-b06'), 8).id, 'jdk-temurin-8u432-b06', 'Java 8 release names')
throws(() => componentFromAdoptium([], 17), 'no build')
throws(() => componentFromAdoptium({ errorMessage: 'x' }, 17), 'an error object')
throws(() => componentFromAdoptium(answer({ link: 'http://example.com/x.zip' }), 17), 'not HTTPS')
throws(() => componentFromAdoptium(answer({ link: 'https://example.com/adoptium/x.zip' }), 17), 'a link outside github.com/adoptium')
throws(() => componentFromAdoptium(answer({ checksum: '' }), 17), 'no checksum')
throws(() => componentFromAdoptium(answer({ size: 'big' }), 17), 'bad size')
throws(() => componentFromAdoptium(answer({ name: 'x.msi', link: 'https://x/x.msi' }), 17), 'an installer, not an archive')
eq(/[\\/]/.test(componentFromAdoptium(answer({}, 'jdk-17/..\\evil'), 17).id), false, 'no path separators in the folder name')

{
  const root = mkdtempSync(path.join(os.tmpdir(), 'orca-java-jdks-'))
  try {
    for (const name of ['jdk-temurin-17.0.13+11', 'jdk-temurin-21-partial', 'jdtls-1.63.0']) mkdirSync(path.join(root, name))
    writeFileSync(path.join(root, 'jdk-temurin-17.0.13+11', '.orca-java'), '{}')
    writeFileSync(path.join(root, 'jdtls-1.63.0', '.orca-java'), '{}')
    eq(downloadedJdkHomes(root).map((p) => path.basename(p)), ['jdk-temurin-17.0.13+11'], 'only finished Temurin installs are JDKs')
    eq(downloadedJdkHomes(path.join(root, 'missing')), [], 'no managed folder yet')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

console.log(failures ? `${failures} failure(s)` : 'jdk download ok')
process.exit(failures ? 1 : 0)
