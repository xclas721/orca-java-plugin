// A JDK for a project that needs a newer Java than any installed: Eclipse Temurin from Adoptium,
// offered by the editor and downloaded only after the person agrees. The build, its size and its
// SHA-256 come from Adoptium's API; provision.ts checks them like every other download and installs
// it under the managed root as jdk-temurin-<release>, which jdks.ts lists and garbage collection
// leaves alone.

import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import type { Component } from './components'
import { managedRoot, PROJECT_JDK_PREFIX } from './provision'

/** Adoptium's names for this platform, or null where it publishes no JDK. */
export function adoptiumPlatform(platform: NodeJS.Platform = process.platform, arch: string = process.arch): { os: string; arch: string } | null {
  const os = platform === 'win32' ? 'windows' : platform === 'darwin' ? 'mac' : platform === 'linux' ? 'linux' : null
  const cpu = arch === 'x64' ? 'x64' : arch === 'arm64' ? 'aarch64' : null
  if (!os || !cpu || (os === 'windows' && cpu === 'aarch64')) return null
  return { os, arch: cpu }
}

/** The API query for the newest GA JDK of one feature version (17, 21, ...). */
export function adoptiumUrl(feature: number, where: { os: string; arch: string }): string {
  const query = new URLSearchParams({ architecture: where.arch, image_type: 'jdk', os: where.os, vendor: 'eclipse' })
  return `https://api.adoptium.net/v3/assets/latest/${feature}/hotspot?${query}`
}

/** The download described by Adoptium's answer, as a component provision.ts can install; throws when it is not usable. */
export function componentFromAdoptium(answer: unknown, feature: number): Component {
  const first = Array.isArray(answer) ? answer[0] : null
  const pkg = first?.binary?.package
  const release = String(first?.release_name ?? '')
  const link = String(pkg?.link ?? '')
  const name = String(pkg?.name ?? '')
  const sha256 = String(pkg?.checksum ?? '').toLowerCase()
  const size = Number(pkg?.size)
  if (!pkg || !release) throw new Error(`Adoptium has no Temurin ${feature} JDK for this platform`)
  // Temurin builds are released on GitHub; a link elsewhere means the answer is not what it should be.
  if (!link.startsWith('https://github.com/adoptium/')) throw new Error(`Adoptium answered a link outside github.com/adoptium: ${link}`)
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error('Adoptium answered without a SHA-256')
  if (!Number.isFinite(size) || size <= 0 || size > 1_000_000_000) throw new Error(`Adoptium answered an unexpected size: ${pkg.size}`)
  const format = /\.zip$/i.test(name || link) ? 'zip' : /\.tar\.gz$/i.test(name || link) ? 'tar.gz' : null
  if (!format) throw new Error(`Adoptium answered an archive this plugin cannot unpack: ${name || link}`)
  const id = `${PROJECT_JDK_PREFIX}${release.replace(/^jdk-?/, '').replace(/[^\w.+-]/g, '_')}`
  const title = `Temurin ${release.replace(/^jdk-?/, '')}`
  return { id, title: { en: title, zh: title }, version: release, download: { url: link, sha256, size, format } }
}

/** JDK homes downloaded this way, for JDK detection. */
export function downloadedJdkHomes(root: string = managedRoot()): string[] {
  try {
    return readdirSync(root)
      .filter((name) => name.startsWith(PROJECT_JDK_PREFIX) && existsSync(path.join(root, name, '.orca-java')))
      .map((name) => path.join(root, name))
  } catch {
    return []
  }
}
