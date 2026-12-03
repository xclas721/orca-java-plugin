// Just enough tar.gz and zip extraction for the JDT LS and JRE archives, so the plugin needs no
// tar/unzip binary (Windows has none it can rely on) and no npm dependency. Entries that would land
// outside the target folder (absolute paths, `..`, links pointing out) are refused.

import { createReadStream, existsSync } from 'node:fs'
import { chmod, copyFile, link, mkdir, open, realpath, symlink, writeFile, type FileHandle } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Writable } from 'node:stream'
import { createGunzip, inflateRawSync } from 'node:zlib'

const WINDOWS = process.platform === 'win32'

/** `dest`/`name`, or an error when `name` would escape `dest`. */
function inside(dest: string, name: string): string {
  const clean = name.replace(/\\/g, '/').replace(/^\.\/+/, '')
  if (!clean || clean.startsWith('/') || /^[a-zA-Z]:/.test(clean) || clean.split('/').includes('..')) {
    throw new Error(`unsafe path in archive: ${name}`)
  }
  const target = path.resolve(dest, clean)
  const root = path.resolve(dest)
  if (target !== root && !target.startsWith(root + path.sep)) throw new Error(`unsafe path in archive: ${name}`)
  return target
}

type Link = { target: string; linkName: string; hard: boolean; mode: number }

/**
 * Throws unless `file`, with the links already made followed, is still inside `dest`: one link
 * pointing into another must not lead a later entry out of the folder.
 */
async function reallyInside(dest: string, file: string, name: string): Promise<void> {
  let existing = file
  while (!existsSync(existing) && path.dirname(existing) !== existing) existing = path.dirname(existing)
  const [real, root] = await Promise.all([realpath(existing), realpath(dest)])
  if (real !== root && !real.startsWith(root + path.sep)) throw new Error(`unsafe link in archive: ${name}`)
}

/** Symbolic links go last, once their targets exist; where the OS refuses them, copy the target. */
async function makeLinks(dest: string, links: Link[]): Promise<void> {
  for (const l of links) {
    const at = inside(dest, l.target)
    await reallyInside(dest, path.dirname(at), l.target)
    await mkdir(path.dirname(at), { recursive: true })
    if (l.hard) {
      const from = inside(dest, l.linkName)
      await reallyInside(dest, from, l.linkName)
      await link(from, at).catch(() => copyFile(from, at))
      continue
    }
    // A link's target is relative to its folder; it must still point inside the archive.
    const resolved = path.resolve(path.dirname(at), l.linkName)
    inside(dest, path.relative(dest, resolved).split(path.sep).join('/'))
    try {
      await symlink(l.linkName, at)
    } catch (error) {
      if (!WINDOWS) throw error
      await copyFile(resolved, at).catch(() => {})
    }
  }
}

// ---- tar.gz -------------------------------------------------------------------------------------

/** Streams a .tar.gz into `dest`: regular files, folders, links, GNU long names and pax paths. */
export async function extractTarGz(archive: string, dest: string): Promise<void> {
  const links: Link[] = []
  let buffer: Buffer = Buffer.alloc(0)
  let file: { handle: FileHandle; left: number; pad: number; target: string; mode: number } | null = null
  let skip = 0
  let longName: string | null = null
  let longLink: string | null = null
  let pax: Record<string, string> = {}
  let globalPax: Record<string, string> = {}
  let meta: { kind: 'L' | 'K' | 'x' | 'g'; size: number; chunks: Buffer[] } | null = null
  let ended = false

  const field = (header: Buffer, start: number, length: number) => {
    const raw = header.subarray(start, start + length)
    const zero = raw.indexOf(0)
    return raw.subarray(0, zero < 0 ? length : zero).toString('utf8')
  }
  const octal = (header: Buffer, start: number, length: number) => {
    // Sizes past 8 GiB use GNU base-256; nothing here is that big.
    if (header[start] & 0x80) throw new Error('tar entry too large')
    const text = field(header, start, length).trim()
    return text ? parseInt(text, 8) : 0
  }
  const parsePax = (data: Buffer) => {
    const out: Record<string, string> = {}
    let at = 0
    while (at < data.length) {
      const space = data.indexOf(0x20, at)
      if (space < 0) break
      const length = parseInt(data.subarray(at, space).toString('ascii'), 10)
      if (!length) break
      const record = data.subarray(space + 1, at + length - 1).toString('utf8')
      const eq = record.indexOf('=')
      if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1)
      at += length
    }
    return out
  }

  async function onHeader(header: Buffer): Promise<void> {
    if (header.every((byte) => byte === 0)) {
      ended = true
      return
    }
    let name = field(header, 0, 100)
    const prefix = header.subarray(257, 263).toString('ascii').startsWith('ustar') ? field(header, 345, 155) : ''
    if (prefix) name = `${prefix}/${name}`
    const size = octal(header, 124, 12)
    const mode = octal(header, 100, 8)
    const type = String.fromCharCode(header[156] || 0x30)
    if (type === 'L' || type === 'K' || type === 'x' || type === 'g') {
      meta = { kind: type, size, chunks: [] }
      skip = 0
      return
    }
    const fullName = longName ?? pax.path ?? globalPax.path ?? name
    const linkName = longLink ?? pax.linkpath ?? field(header, 157, 100)
    longName = longLink = null
    pax = {}
    const pad = (512 - (size % 512)) % 512
    if (type === '5') {
      await mkdir(inside(dest, fullName), { recursive: true })
      skip = size + pad
    } else if (type === '2' || type === '1') {
      links.push({ target: fullName, linkName, hard: type === '1', mode })
      skip = size + pad
    } else if (type === '0' || type === '7') {
      const target = inside(dest, fullName)
      await mkdir(path.dirname(target), { recursive: true })
      const handle = await open(target, 'w')
      file = { handle, left: size, pad, target, mode }
      if (!size) await finishFile()
    } else {
      // Devices, FIFOs and the like have no place in these archives: skip them.
      skip = size + pad
    }
  }

  async function finishFile(): Promise<void> {
    const done = file!
    file = null
    await done.handle.close()
    if (!WINDOWS && done.mode) await chmod(done.target, done.mode & 0o7777)
    skip = done.pad
  }

  async function consume(): Promise<void> {
    for (;;) {
      if (ended) {
        buffer = Buffer.alloc(0)
        return
      }
      if (skip) {
        const n = Math.min(skip, buffer.length)
        buffer = buffer.subarray(n)
        skip -= n
        if (skip) return
      }
      if (meta) {
        const need = meta.size - meta.chunks.reduce((sum, c) => sum + c.length, 0)
        const n = Math.min(need, buffer.length)
        meta.chunks.push(buffer.subarray(0, n))
        buffer = buffer.subarray(n)
        if (n < need) return
        const data = Buffer.concat(meta.chunks)
        const kind: 'L' | 'K' | 'x' | 'g' = meta.kind
        meta = null
        if (kind === 'L') longName = field(data, 0, data.length)
        else if (kind === 'K') longLink = field(data, 0, data.length)
        else if (kind === 'x') pax = parsePax(data)
        else globalPax = { ...globalPax, ...parsePax(data) }
        skip = (512 - (data.length % 512)) % 512
        continue
      }
      if (file) {
        const n = Math.min(file.left, buffer.length)
        if (n) await file.handle.write(buffer.subarray(0, n))
        buffer = buffer.subarray(n)
        file.left -= n
        if (file.left) return
        await finishFile()
        continue
      }
      if (buffer.length < 512) return
      const header = buffer.subarray(0, 512)
      buffer = buffer.subarray(512)
      await onHeader(header)
    }
  }

  await mkdir(dest, { recursive: true })
  try {
    await pipeline(
      createReadStream(archive),
      createGunzip(),
      new Writable({
        write(chunk: Buffer, _encoding, callback) {
          buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk
          consume().then(() => callback(), callback)
        },
      }),
    )
  } finally {
    await (file as { handle: FileHandle } | null)?.handle.close().catch(() => {})
  }
  if (!ended && (file || meta || buffer.length)) throw new Error('truncated tar archive')
  await makeLinks(dest, links)
}

// ---- zip ----------------------------------------------------------------------------------------

/** Extracts a .zip (stored or deflated entries; zip64 sizes) into `dest`. */
export async function extractZip(archive: string, dest: string): Promise<void> {
  const handle = await open(archive, 'r')
  try {
    const { size } = await handle.stat()
    const read = async (position: number, length: number) => {
      const out = Buffer.alloc(length)
      const { bytesRead } = await handle.read(out, 0, length, position)
      if (bytesRead !== length) throw new Error('truncated zip archive')
      return out
    }
    // End of central directory: the last record, followed by a comment of up to 64 KiB.
    const tailLength = Math.min(size, 22 + 0xffff)
    const tail = await read(size - tailLength, tailLength)
    const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
    if (eocd < 0) throw new Error('not a zip archive')
    let entries = tail.readUInt16LE(eocd + 10)
    let cdSize = tail.readUInt32LE(eocd + 12)
    let cdOffset = tail.readUInt32LE(eocd + 16)
    if (entries === 0xffff || cdOffset === 0xffffffff) {
      const locator = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x06, 0x07]), eocd)
      if (locator < 0) throw new Error('broken zip64 archive')
      const record = await read(Number(tail.readBigUInt64LE(locator + 8)), 56)
      entries = Number(record.readBigUInt64LE(32))
      cdSize = Number(record.readBigUInt64LE(40))
      cdOffset = Number(record.readBigUInt64LE(48))
    }
    const cd = await read(cdOffset, cdSize)
    const links: Link[] = []
    await mkdir(dest, { recursive: true })
    let at = 0
    for (let i = 0; i < entries; i++) {
      if (cd.readUInt32LE(at) !== 0x02014b50) throw new Error('broken zip central directory')
      const method = cd.readUInt16LE(at + 10)
      let compressed = cd.readUInt32LE(at + 20)
      let uncompressed = cd.readUInt32LE(at + 24)
      const nameLength = cd.readUInt16LE(at + 28)
      const extraLength = cd.readUInt16LE(at + 30)
      const commentLength = cd.readUInt16LE(at + 32)
      const madeBy = cd.readUInt16LE(at + 4) >> 8
      const external = cd.readUInt32LE(at + 38)
      let local = cd.readUInt32LE(at + 42)
      const name = cd.subarray(at + 46, at + 46 + nameLength).toString('utf8')
      const extra = cd.subarray(at + 46 + nameLength, at + 46 + nameLength + extraLength)
      // zip64 extended information: only the fields that overflowed are present, in this order.
      for (let e = 0; e + 4 <= extra.length; ) {
        const id = extra.readUInt16LE(e)
        const length = extra.readUInt16LE(e + 2)
        if (id === 0x0001) {
          let p = e + 4
          if (uncompressed === 0xffffffff) (uncompressed = Number(extra.readBigUInt64LE(p))), (p += 8)
          if (compressed === 0xffffffff) (compressed = Number(extra.readBigUInt64LE(p))), (p += 8)
          if (local === 0xffffffff) local = Number(extra.readBigUInt64LE(p))
        }
        e += 4 + length
      }
      at += 46 + nameLength + extraLength + commentLength

      const unixMode = madeBy === 3 ? external >>> 16 : 0
      const target = inside(dest, name)
      if (name.endsWith('/')) {
        await mkdir(target, { recursive: true })
        continue
      }
      const header = await read(local, 30)
      if (header.readUInt32LE(0) !== 0x04034b50) throw new Error('broken zip entry')
      const start = local + 30 + header.readUInt16LE(26) + header.readUInt16LE(28)
      const raw = compressed ? await read(start, compressed) : Buffer.alloc(0)
      const data = method === 0 ? raw : method === 8 ? inflateRawSync(raw) : null
      if (!data) throw new Error(`unsupported zip compression ${method} for ${name}`)
      if (data.length !== uncompressed) throw new Error(`corrupt zip entry ${name}`)
      if ((unixMode & 0o170000) === 0o120000) {
        links.push({ target: name, linkName: data.toString('utf8'), hard: false, mode: unixMode })
        continue
      }
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, data)
      if (!WINDOWS && unixMode & 0o777) await chmod(target, unixMode & 0o7777)
    }
    await makeLinks(dest, links)
  } finally {
    await handle.close()
  }
}

