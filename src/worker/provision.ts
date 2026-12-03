// Downloads and installs the pinned components (components.ts) into the plugin's own folder:
//
//   <state>/runtime/<component id>/            one folder per exact version, never modified once done
//   <state>/runtime/<component id>/.orca-java  marker written last: the install is complete
//   <state>/runtime/.downloads/                partial downloads, deleted on success or failure
//
// Several Orca windows, or a development and an installed copy of the plugin, may start at once:
// a lock folder per component makes one of them download while the others wait for its marker.
// Every download is size- and SHA-256-checked before anything is extracted, extraction goes to a
// temporary folder, and only a complete, checked tree is renamed into place.

import { createHash, randomBytes } from 'node:crypto'
import { createWriteStream, existsSync } from 'node:fs'
import { mkdir, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'
import { extractTarGz, extractZip } from './archive'
import { noProxy, systemProxy } from './hostEnv'
import type { Component } from './components'
import { messages, t } from '../i18n'

const M = messages({
  installing: { en: 'Installing {0}…', zh: '正在安裝 {0}…' },
  waiting: { en: 'Waiting for another Orca window to install {0}…', zh: '等待另一個 Orca 視窗安裝 {0}…' },
  retrying: { en: 'Download of {0} failed, retrying…', zh: '{0} 下載失敗，重試中…' },
  downloading: { en: 'Downloading {0}… {1}% of {2} MB', zh: '正在下載 {0}… {1}%（共 {2} MB）' },
  downloadFailed: { en: 'Could not download {0} ({1}): {2}', zh: '無法下載 {0}（{1}）：{2}' },
  notInstalled: { en: '{0} did not install correctly', zh: '{0} 沒有正確安裝' },
  unexpectedLayout: { en: 'unexpected archive layout', zh: '壓縮檔的內容不符預期' },
  tooManyRedirects: { en: 'too many redirects', zh: '重新導向次數過多' },
  stalled: { en: 'the download stalled', zh: '下載停住了' },
  tooLarge: { en: 'larger than the expected {0} bytes', zh: '超過預期的 {0} 位元組' },
  incomplete: { en: 'got {0} of {1} bytes', zh: '只收到 {1} 位元組中的 {0}' },
  // Both must say "SHA-256": download() does not retry a message that does.
  checksumMismatch: { en: 'SHA-256 mismatch (expected {0}, got {1})', zh: 'SHA-256 不符（預期 {0}，實際 {1}）' },
  notHttps: { en: 'refusing non-HTTPS URL {0}', zh: '拒絕非 HTTPS 的網址 {0}' },
  connectionTimedOut: { en: 'connection timed out', zh: '連線逾時' },
  proxyAnswered: { en: 'proxy {0} answered {1}', zh: 'Proxy {0} 回應 {1}' },
  proxyTimedOut: { en: 'proxy {0} timed out', zh: 'Proxy {0} 逾時' },
  proxyError: { en: 'proxy {0}: {1}', zh: 'Proxy {0}：{1}' },
})

export type Progress = (text: string) => void

const MARKER = '.orca-java'
/** Folder name prefix of JDKs downloaded for projects (jdkDownload.ts); never garbage-collected. */
export const PROJECT_JDK_PREFIX = 'jdk-temurin-'
const LOCK_STALE_MS = 2 * 60_000
const LOCK_HEARTBEAT_MS = 20_000
const IDLE_TIMEOUT_MS = 60_000
const ATTEMPTS = 3
/** Unused component versions are removed this long after they were last started. */
const KEEP_UNUSED_MS = 14 * 24 * 60 * 60_000

/** Per-user cache folder: JDT LS workspaces, managed downloads. */
export function stateRoot(): string {
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'orca-java')
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Caches', 'orca-java')
  return path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'orca-java')
}

export const managedRoot = () => path.join(stateRoot(), 'runtime')

/** The installed folder (or jar) of a component, if a previous install finished. */
export function installed(component: Component): string | null {
  const dir = path.join(managedRoot(), component.id)
  return existsSync(path.join(dir, MARKER)) ? payload(component, dir) : null
}

const payload = (component: Component, dir: string) =>
  component.download.format === 'jar' ? path.join(dir, path.basename(new URL(component.download.url).pathname)) : dir

/** Marks a component as used now, so garbage collection keeps it. */
export async function touch(component: Component): Promise<void> {
  const marker = path.join(managedRoot(), component.id, MARKER)
  const now = new Date()
  await utimes(marker, now, now).catch(() => {})
}

const inFlight = new Map<string, Promise<string>>()

/** Installs `component` if needed and returns its folder (or jar path). */
export function ensure(component: Component, progress: Progress): Promise<string> {
  const done = installed(component)
  if (done) return Promise.resolve(done)
  let running = inFlight.get(component.id)
  if (!running) {
    running = install(component, progress).finally(() => inFlight.delete(component.id))
    inFlight.set(component.id, running)
  }
  return running
}

async function install(component: Component, progress: Progress): Promise<string> {
  const root = managedRoot()
  const dir = path.join(root, component.id)
  await mkdir(root, { recursive: true })
  const release = await lock(path.join(root, `${component.id}.lock`), () => installed(component) !== null, progress, component)
  try {
    const already = installed(component)
    if (already) return already
    const downloads = path.join(root, '.downloads')
    await mkdir(downloads, { recursive: true })
    const file = path.join(downloads, `${component.id}-${randomBytes(4).toString('hex')}.part`)
    const temp = path.join(root, `.tmp-${component.id}-${randomBytes(4).toString('hex')}`)
    try {
      await download(component, file, progress)
      progress(t(M.installing, t(component.title)))
      await rm(dir, { recursive: true, force: true })
      let tree: string
      if (component.download.format === 'jar') {
        tree = temp
        await mkdir(tree, { recursive: true })
        await rename(file, payload(component, tree))
      } else {
        const unpacked = path.join(temp, 'unpacked')
        if (component.download.format === 'zip') await extractZip(file, unpacked)
        else await extractTarGz(file, unpacked)
        // Some JDK archives wrap the runtime in jdk-.../ (macOS: jdk-.../Contents/Home/).
        tree = await findHome(unpacked)
      }
      const marker = { id: component.id, version: component.version, sha256: component.download.sha256, url: component.download.url, installedAt: new Date().toISOString() }
      await writeFile(path.join(tree, MARKER), JSON.stringify(marker, null, 2))
      await rename(tree, dir)
    } finally {
      await rm(file, { force: true }).catch(() => {})
      await rm(temp, { recursive: true, force: true }).catch(() => {})
    }
    const done = installed(component)
    if (!done) throw new Error(t(M.notInstalled, t(component.title)))
    return done
  } finally {
    await release()
  }
}

/** The folder in an extracted archive that holds the payload: a JDK home, or JDT LS's own root. */
async function findHome(unpacked: string): Promise<string> {
  const looksLikeHome = (dir: string) => existsSync(path.join(dir, 'release')) || existsSync(path.join(dir, 'plugins'))
  if (looksLikeHome(unpacked)) return unpacked
  // A VS Code extension (.vsix): only its JDT LS bundles are wanted.
  const server = path.join(unpacked, 'extension', 'server')
  if (existsSync(server)) return server
  for (const name of await readdir(unpacked)) {
    const top = path.join(unpacked, name)
    if (looksLikeHome(top)) return top
    const mac = path.join(top, 'Contents', 'Home')
    if (looksLikeHome(mac)) return mac
  }
  throw new Error(t(M.unexpectedLayout))
}

// ---- locking ------------------------------------------------------------------------------------

/**
 * Takes `lockDir` (mkdir is atomic everywhere), or waits while another process holds it, until
 * `finished()` says that process got the job done. A lock nobody refreshed for LOCK_STALE_MS
 * belonged to a process that died and is taken over.
 */
async function lock(lockDir: string, finished: () => boolean, progress: Progress, component: Component): Promise<() => Promise<void>> {
  let waitingSaid = false
  for (;;) {
    try {
      await mkdir(lockDir)
      await writeFile(path.join(lockDir, 'owner'), `${process.pid} ${os.hostname()}`).catch(() => {})
      const heartbeat = setInterval(() => {
        const now = new Date()
        void utimes(lockDir, now, now).catch(() => {})
      }, LOCK_HEARTBEAT_MS)
      heartbeat.unref?.()
      return async () => {
        clearInterval(heartbeat)
        await rm(lockDir, { recursive: true, force: true }).catch(() => {})
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    if (finished()) return async () => {}
    const age = await stat(lockDir).then((s) => Date.now() - s.mtimeMs, () => 0)
    if (age > LOCK_STALE_MS) {
      await rm(lockDir, { recursive: true, force: true }).catch(() => {})
      continue
    }
    if (!waitingSaid) progress(t(M.waiting, t(component.title)))
    waitingSaid = true
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
}

// ---- download -----------------------------------------------------------------------------------

async function download(component: Component, file: string, progress: Progress): Promise<void> {
  let lastError: unknown
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      await downloadOnce(component, file, progress)
      return
    } catch (error) {
      lastError = error
      await rm(file, { force: true }).catch(() => {})
      // A checksum mismatch will not fix itself by retrying.
      if ((error as Error).message.includes('SHA-256') || attempt === ATTEMPTS) break
      progress(t(M.retrying, t(component.title)))
      await new Promise((resolve) => setTimeout(resolve, attempt * 2000))
    }
  }
  throw new Error(t(M.downloadFailed, t(component.title), component.download.url, (lastError as Error)?.message ?? lastError))
}

function downloadOnce(component: Component, file: string, progress: Progress): Promise<void> {
  const { url, sha256, size } = component.download
  return new Promise((resolve, reject) => {
    let settled = false
    const fail = (error: Error) => {
      if (settled) return
      settled = true
      reject(error)
    }
    const fetchUrl = (target: string, redirects: number) => {
      get(target, (error, response) => {
        if (error) return fail(error)
        const res = response!
        const status = res.statusCode ?? 0
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume()
          if (redirects >= 8) return fail(new Error(t(M.tooManyRedirects)))
          return fetchUrl(new URL(res.headers.location, target).href, redirects + 1)
        }
        if (status !== 200) {
          res.resume()
          return fail(new Error(`HTTP ${status}`))
        }
        const hash = createHash('sha256')
        const out = createWriteStream(file)
        let received = 0
        let lastPercent = -1
        res.setTimeout(IDLE_TIMEOUT_MS, () => res.destroy(new Error(t(M.stalled))))
        res.on('data', (chunk: Buffer) => {
          received += chunk.length
          hash.update(chunk)
          if (received > size) res.destroy(new Error(t(M.tooLarge, size)))
          const percent = Math.floor((100 * received) / size)
          if (percent !== lastPercent && percent % 2 === 0) {
            lastPercent = percent
            progress(t(M.downloading, t(component.title), Math.min(percent, 100), (size / 1048576).toFixed(0)))
          }
        })
        res.on('error', (e) => {
          out.destroy()
          fail(e)
        })
        res.pipe(out)
        out.on('error', fail)
        out.on('finish', () => {
          if (settled) return
          if (received !== size) return fail(new Error(t(M.incomplete, received, size)))
          const actual = hash.digest('hex')
          if (actual !== sha256) return fail(new Error(t(M.checksumMismatch, sha256, actual)))
          settled = true
          resolve()
        })
      })
    }
    fetchUrl(url, 0)
  })
}

const USER_AGENT = 'orca-java-plugin'

/** A small JSON document over HTTPS (same proxy rules as downloads), at most `maxBytes`. */
export function fetchJson(target: string, maxBytes = 1_000_000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const fetchUrl = (url: string, redirects: number) => {
      get(url, (error, response) => {
        if (error) return reject(error)
        const res = response!
        const status = res.statusCode ?? 0
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume()
          if (redirects >= 8) return reject(new Error(t(M.tooManyRedirects)))
          return fetchUrl(new URL(res.headers.location, url).href, redirects + 1)
        }
        if (status !== 200) {
          res.resume()
          return reject(new Error(`HTTP ${status}`))
        }
        const chunks: Buffer[] = []
        let received = 0
        res.setTimeout(IDLE_TIMEOUT_MS, () => res.destroy(new Error(t(M.stalled))))
        res.on('data', (chunk: Buffer) => {
          received += chunk.length
          if (received > maxBytes) res.destroy(new Error(t(M.tooLarge, maxBytes)))
          else chunks.push(chunk)
        })
        res.on('error', reject)
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
          } catch (e) {
            reject(e)
          }
        })
      })
    }
    fetchUrl(target, 0)
  })
}

/** GET over HTTPS, through HTTPS_PROXY / HTTP_PROXY (CONNECT tunnel) unless NO_PROXY matches. */
function get(target: string, callback: (error: Error | null, response?: http.IncomingMessage) => void): void {
  const url = new URL(target)
  if (url.protocol !== 'https:') return callback(new Error(t(M.notHttps, target)))
  const port = Number(url.port || 443)
  const options: https.RequestOptions = {
    host: url.hostname,
    port,
    path: url.pathname + url.search,
    headers: { 'User-Agent': USER_AGENT, Accept: '*/*' },
    timeout: IDLE_TIMEOUT_MS,
  }
  const proxy = proxyFor(url)
  const send = (extra: https.RequestOptions) => {
    const request = https.get({ ...options, ...extra }, (res) => callback(null, res))
    request.on('timeout', () => request.destroy(new Error(t(M.connectionTimedOut))))
    request.on('error', (error) => callback(error))
  }
  if (!proxy) return send({})
  const connect = (proxy.protocol === 'https:' ? https : http).request({
    host: proxy.hostname,
    port: Number(proxy.port || (proxy.protocol === 'https:' ? 443 : 80)),
    method: 'CONNECT',
    path: `${url.hostname}:${port}`,
    headers: {
      Host: `${url.hostname}:${port}`,
      'User-Agent': USER_AGENT,
      ...(proxy.username ? { 'Proxy-Authorization': `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}` } : {}),
    },
    timeout: IDLE_TIMEOUT_MS,
  })
  connect.on('connect', (res, socket) => {
    if (res.statusCode !== 200) {
      socket.destroy()
      return callback(new Error(t(M.proxyAnswered, proxy.host, res.statusCode)))
    }
    send({ createConnection: () => tls.connect({ socket, servername: url.hostname }), agent: false })
  })
  connect.on('timeout', () => connect.destroy(new Error(t(M.proxyTimedOut, proxy.host))))
  connect.on('error', (error) => callback(new Error(t(M.proxyError, proxy.host, error.message))))
  connect.end()
}

let proxySetting = ''
/** The downloadProxy setting: a proxy URL, "direct", or empty for the system's. */
export function configureDownloads(options: { proxy?: string }): void {
  proxySetting = options.proxy?.trim() ?? ''
}

function proxyFor(url: URL): URL | null {
  if (proxySetting === 'direct') return null
  const host = url.hostname.toLowerCase()
  if (!proxySetting && noProxy().some((entry) => entry === '*' || host === entry.replace(/^\./, '') || host.endsWith(entry.startsWith('.') ? entry : `.${entry}`))) return null
  const value = proxySetting || systemProxy()
  if (!value) return null
  try {
    return new URL(value.includes('://') ? value : `http://${value}`)
  } catch {
    return null
  }
}

// ---- garbage collection -------------------------------------------------------------------------

/**
 * Removes component versions this plugin no longer pins once nobody has started them for a while
 * (another Orca window may still run an older plugin from them), and leftovers of interrupted
 * installs. Best effort: a folder in use stays (Windows refuses to delete it).
 */
export async function collectGarbage(current: Component[], log: (line: string) => void): Promise<void> {
  const root = managedRoot()
  const keep = new Set(current.map((c) => c.id))
  let names: string[]
  try {
    names = await readdir(root)
  } catch {
    return
  }
  for (const name of names) {
    const full = path.join(root, name)
    try {
      if (name === '.downloads' || name.startsWith('.tmp-')) {
        const age = Date.now() - (await stat(full)).mtimeMs
        if (age > LOCK_STALE_MS * 5 && !(await anyLock(root))) await rm(full, { recursive: true, force: true })
        continue
      }
      // JDKs the person chose to download for their projects stay until they delete them.
      if (keep.has(name) || name.endsWith('.lock') || name.startsWith(PROJECT_JDK_PREFIX)) continue
      const marker = path.join(full, MARKER)
      const used = existsSync(marker) ? (await stat(marker)).mtimeMs : (await stat(full)).mtimeMs
      if (Date.now() - used > KEEP_UNUSED_MS) {
        await rm(full, { recursive: true, force: true })
        log(`[provision] removed unused ${name}`)
      }
    } catch (error) {
      log(`[provision] could not clean up ${name}: ${(error as Error).message}`)
    }
  }
}

async function anyLock(root: string): Promise<boolean> {
  return (await readdir(root).catch(() => [] as string[])).some((name) => name.endsWith('.lock'))
}

