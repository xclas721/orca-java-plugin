// Downloads the pinned components into a throwaway state folder and checks what landed there,
// plus the failure paths (checksum mismatch, unsafe archive entries, garbage collection).
// Network: ~110 MB. Run: npm run test:provision
import { execFileSync } from 'node:child_process'
import { mkdtempSync, existsSync, mkdirSync, writeFileSync, utimesSync, readdirSync, rmSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'

const scratch = mkdtempSync(path.join(os.tmpdir(), 'orca-java-provision-'))
// stateRoot() reads these, so everything lands in the scratch folder.
process.env.LOCALAPPDATA = scratch
process.env.XDG_CACHE_HOME = scratch
if (process.platform === 'darwin') process.env.HOME = scratch

const { JDTLS, LOMBOK, JAVA_DEBUG, JAVA_TEST, jreComponent } = await import('../src/worker/components')
const { ensure, installed, managedRoot, collectGarbage, configureDownloads } = await import('../src/worker/provision')
const { extractTarGz } = await import('../src/worker/archive')
const { readJdk } = await import('../src/worker/jdks')

let failures = 0
const check = (ok: unknown, what: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) failures++
}
const progress: string[] = []
const report = (text: string) => {
  if (progress[progress.length - 1] !== text) progress.push(text)
}

try {
  // 1. Pinned components, two callers at once share one download.
  const jre = jreComponent()
  check(jre, `a JRE build exists for ${process.platform}-${process.arch}`)
  const started = Date.now()
  const [jdtls, jdtlsAgain, lombok, jreHome] = await Promise.all([
    ensure(JDTLS, report),
    ensure(JDTLS, report),
    ensure(LOMBOK, report),
    jre ? ensure(jre, report) : Promise.resolve(null),
  ])
  console.log(`     downloaded in ${((Date.now() - started) / 1000).toFixed(1)}s; ${progress.length} progress messages, e.g. ${progress[Math.floor(progress.length / 2)]}`)
  check(jdtls === jdtlsAgain, 'concurrent ensure() calls share one install')
  check(existsSync(path.join(jdtls, 'plugins')) && readdirSync(path.join(jdtls, 'plugins')).some((n) => n.startsWith('org.eclipse.equinox.launcher_')), 'JDT LS has its launcher')
  check(existsSync(path.join(jdtls, `config_${process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux'}`)), 'JDT LS has its platform config')
  check(lombok.endsWith('lombok-1.18.48.jar') && existsSync(lombok), 'Lombok jar in place')
  if (jreHome) {
    const jdk = readJdk(jreHome)
    check(jdk?.major === 25, `JRE reads as Java 25 (${jdk?.version})`)
    const java = path.join(jreHome, 'bin', process.platform === 'win32' ? 'java.exe' : 'java')
    const version = execFileSync(java, ['-version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    check(jdk?.debugger === true, 'JRE has jdk.jdi, which the debugger needs')
    check(true, `JRE runs: ${String(version).split('\n')[0] || 'ok'}`)
  }
  // The debugger and test runner come out of their VS Code extensions (extension/server/*.jar).
  const [debugHome, testHome] = await Promise.all([ensure(JAVA_DEBUG, report), ensure(JAVA_TEST, report)])
  check(readdirSync(debugHome).some((n) => n.startsWith('com.microsoft.java.debug.plugin-') && n.endsWith('.jar')), `java-debug plugin jar in place (${debugHome})`)
  const testJars = readdirSync(testHome)
  check(testJars.some((n) => n.startsWith('com.microsoft.java.test.plugin-')), 'vscode-java-test plugin jar in place')
  check(testJars.some((n) => n.startsWith('junit-jupiter-engine')) && testJars.some((n) => n.startsWith('com.microsoft.java.test.runner')), 'JUnit engine and TestNG runner jars in place')
  check(installed(JDTLS) === jdtls, 'installed() sees the finished install')
  check(!readdirSync(managedRoot()).some((n) => n.endsWith('.lock') || n.startsWith('.tmp-')), 'no locks or temp folders left')

  // 1b. Behind a company proxy: downloads go through a CONNECT tunnel, with the credentials of the
  // proxy URL; a proxy that refuses says so.
  {
    const seen: { target: string; auth: string }[] = []
    let refuse = false
    const proxy = http.createServer()
    proxy.on('connect', (request, client, head) => {
      seen.push({ target: request.url ?? '', auth: String(request.headers['proxy-authorization'] ?? '') })
      if (refuse) {
        client.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n')
        return
      }
      const [host, port] = (request.url ?? '').split(':')
      const upstream = net.connect(Number(port || 443), host, () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (head.length) upstream.write(head)
        upstream.pipe(client)
        client.pipe(upstream)
      })
      upstream.on('error', () => client.destroy())
      client.on('error', () => upstream.destroy())
    })
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve))
    const port = (proxy.address() as net.AddressInfo).port
    try {
      configureDownloads({ proxy: `http://orca:s3cret@127.0.0.1:${port}` })
      const viaProxy = await ensure({ ...LOMBOK, id: 'lombok-via-proxy' }, () => {})
      const expected = `Basic ${Buffer.from('orca:s3cret').toString('base64')}`
      check(existsSync(viaProxy) && seen.some((s) => s.target.startsWith('repo.maven.apache.org:443')), `download goes through the proxy (${seen.map((s) => s.target).join(', ')})`)
      check(seen.every((s) => s.auth === expected), 'the proxy receives the credentials from its URL')
      refuse = true
      let refused = ''
      await ensure({ ...LOMBOK, id: 'lombok-proxy-refused' }, () => {}).catch((e: Error) => (refused = e.message))
      check(/407/.test(refused) && /proxy/i.test(refused), `a proxy that refuses is named in the error (${refused.split('\n')[0].slice(0, 110)})`)
      check(!existsSync(path.join(managedRoot(), 'lombok-proxy-refused')), 'nothing installed after the proxy refused')
      configureDownloads({ proxy: 'direct' })
      const before = seen.length
      await ensure({ ...LOMBOK, id: 'lombok-direct' }, () => {})
      check(seen.length === before, '"direct" bypasses the proxy')
    } finally {
      configureDownloads({ proxy: '' })
      proxy.close()
    }
  }

  // 2. A checksum mismatch fails and leaves nothing behind.
  const bad = { ...LOMBOK, id: 'lombok-bad', download: { ...LOMBOK.download, sha256: '0'.repeat(64) } }
  let error = ''
  await ensure(bad, () => {}).catch((e: Error) => (error = e.message))
  check(error.includes('SHA-256'), `bad checksum is refused (${error.slice(0, 80)}…)`)
  check(!existsSync(path.join(managedRoot(), 'lombok-bad')), 'nothing installed after a bad checksum')

  // 3. Archive entries that would escape the target folder.
  const tarEntry = (name: string, body: string, type = '0') => {
    const header = Buffer.alloc(512)
    header.write(name, 0, 'utf8')
    header.write('0000644\0', 100)
    header.write('0000000\0', 108)
    header.write('0000000\0', 116)
    header.write(body.length.toString(8).padStart(11, '0') + '\0', 124)
    header.write('00000000000\0', 136)
    header.write(type, 156)
    header.write('ustar\0', 257)
    header.write('00', 263)
    header.fill(' ', 148, 156)
    let sum = 0
    for (const byte of header) sum += byte
    header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148)
    const data = Buffer.alloc(Math.ceil(body.length / 512) * 512)
    data.write(body)
    return Buffer.concat([header, data])
  }
  const evilDir = path.join(scratch, 'evil')
  mkdirSync(evilDir)
  const evil = path.join(evilDir, 'evil.tar.gz')
  writeFileSync(evil, gzipSync(Buffer.concat([tarEntry('ok/file.txt', 'fine'), tarEntry('../escaped.txt', 'bad'), Buffer.alloc(1024)])))
  error = ''
  await extractTarGz(evil, path.join(evilDir, 'out')).catch((e: Error) => (error = e.message))
  check(error.includes('unsafe path') && !existsSync(path.join(evilDir, 'escaped.txt')), 'tar entry with .. is refused')
  writeFileSync(evil, gzipSync(Buffer.concat([tarEntry('ok/file.txt', 'fine'), Buffer.alloc(1024)])))
  await extractTarGz(evil, path.join(evilDir, 'good'))
  check(existsSync(path.join(evilDir, 'good', 'ok', 'file.txt')), 'plain tar entry extracts')

  // 4. Garbage collection: an old, unused version goes; the pinned ones stay.
  const old = path.join(managedRoot(), 'jdtls-0.0.1')
  mkdirSync(old)
  writeFileSync(path.join(old, '.orca-java'), '{}')
  const longAgo = new Date(Date.now() - 30 * 24 * 60 * 60_000)
  utimesSync(path.join(old, '.orca-java'), longAgo, longAgo)
  const recent = path.join(managedRoot(), 'jdtls-0.0.2')
  mkdirSync(recent)
  writeFileSync(path.join(recent, '.orca-java'), '{}')
  await collectGarbage([JDTLS, LOMBOK, JAVA_DEBUG, JAVA_TEST, ...(jre ? [jre] : [])], () => {})
  check(!existsSync(old), 'unused version older than two weeks removed')
  check(existsSync(recent) && existsSync(jdtls), 'recently used and pinned versions kept')
} finally {
  if (!process.argv.includes('--keep')) rmSync(scratch, { recursive: true, force: true, maxRetries: 5 })
  else console.log(`kept ${scratch}`)
}
console.log(failures ? `${failures} failure(s)` : 'provision ok')
process.exit(failures ? 1 : 0)
