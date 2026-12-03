// Orca starts plugin workers with a trimmed environment: no JAVA_HOME, no ProgramFiles, no
// HTTPS_PROXY. This reads what the person actually configured: on Windows from the registry (user
// and system environment, JDK installer records, the system proxy), elsewhere from a login shell
// (where JAVA_HOME and proxies are usually exported). Every lookup is cached and time-limited.

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const WINDOWS = process.platform === 'win32'
const TIMEOUT_MS = 4000

function run(command: string, args: string[]): string {
  try {
    const result = spawnSync(command, args, { encoding: 'utf8', timeout: TIMEOUT_MS, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    return result.status === 0 ? result.stdout : ''
  } catch {
    return ''
  }
}

const regExe = () => path.join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'System32', 'reg.exe')

/** `reg query` output: one value per line, `    Name    REG_SZ    Data`. */
function parseReg(output: string): { key: string; name: string; value: string }[] {
  const out: { key: string; name: string; value: string }[] = []
  let key = ''
  for (const line of output.split(/\r?\n/)) {
    if (/^HKEY_/.test(line)) key = line.trim()
    const m = /^\s+(.+?)\s+(REG_SZ|REG_EXPAND_SZ|REG_DWORD)\s+(.*)$/.exec(line)
    if (m) out.push({ key, name: m[1], value: m[2] === 'REG_EXPAND_SZ' ? expand(m[3].trim()) : m[3].trim() })
  }
  return out
}

function expand(value: string): string {
  return value.replace(/%([^%]+)%/g, (whole, name: string) => process.env[name] ?? windowsDefaults()[name.toLowerCase()] ?? whole)
}

function windowsDefaults(): Record<string, string> {
  const drive = process.env.SystemDrive || 'C:'
  return {
    systemdrive: drive,
    programfiles: `${drive}\\Program Files`,
    'programfiles(x86)': `${drive}\\Program Files (x86)`,
    programw6432: `${drive}\\Program Files`,
    userprofile: os.homedir(),
    localappdata: path.join(os.homedir(), 'AppData', 'Local'),
    systemroot: `${drive}\\Windows`,
  }
}

let windowsEnv: Record<string, string> | null = null
/** User variables override system ones, as in a new Windows session. */
function windowsEnvironment(): Record<string, string> {
  if (windowsEnv) return windowsEnv
  const env: Record<string, string> = {}
  for (const key of ['HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment', 'HKCU\\Environment']) {
    for (const v of parseReg(run(regExe(), ['query', key]))) env[v.name.toLowerCase()] = v.value
  }
  return (windowsEnv = env)
}

let shellEnv: Record<string, string> | null = null
/** The variables a login shell exports (macOS / Linux). */
function loginShellEnvironment(): Record<string, string> {
  if (shellEnv) return shellEnv
  const shell = [process.env.SHELL, process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash', '/bin/sh'].find((s) => s && existsSync(s))
  const env: Record<string, string> = {}
  if (shell) {
    const marker = '__ORCA_JAVA_ENV__'
    const output = run(shell, ['-ilc', `printf '${marker}'; env; printf '${marker}'`])
    const body = output.split(marker)[1] ?? ''
    for (const line of body.split('\n')) {
      const eq = line.indexOf('=')
      if (eq > 0) env[line.slice(0, eq)] = line.slice(eq + 1)
    }
  }
  return (shellEnv = env)
}

/** An environment variable as the person set it, even when Orca did not pass it to the worker. */
export function userEnv(name: string): string {
  const own = process.env[name] ?? process.env[name.toUpperCase()] ?? process.env[name.toLowerCase()]
  if (own) return own
  if (WINDOWS) return windowsEnvironment()[name.toLowerCase()] ?? windowsDefaults()[name.toLowerCase()] ?? ''
  const shell = loginShellEnvironment()
  return shell[name] ?? shell[name.toUpperCase()] ?? shell[name.toLowerCase()] ?? ''
}

/** JDK homes recorded by Windows installers (Oracle, Adoptium, Zulu, Microsoft, Corretto, Liberica...). */
export function registryJdks(): string[] {
  if (!WINDOWS) return []
  const homes = new Set<string>()
  const roots = [
    'HKLM\\SOFTWARE\\JavaSoft\\JDK',
    'HKLM\\SOFTWARE\\JavaSoft\\Java Development Kit',
    'HKLM\\SOFTWARE\\Eclipse Adoptium\\JDK',
    'HKLM\\SOFTWARE\\Eclipse Foundation\\JDK',
    'HKLM\\SOFTWARE\\AdoptOpenJDK\\JDK',
    'HKLM\\SOFTWARE\\Azul Systems\\Zulu',
    'HKLM\\SOFTWARE\\Microsoft\\JDK',
    'HKLM\\SOFTWARE\\Amazon Corretto',
    'HKLM\\SOFTWARE\\BellSoft\\Liberica',
    'HKLM\\SOFTWARE\\Semeru',
    'HKCU\\SOFTWARE\\Eclipse Adoptium\\JDK',
  ]
  for (const root of roots) {
    for (const v of parseReg(run(regExe(), ['query', root, '/s']))) {
      if (/^(JavaHome|Path|InstallationPath)$/i.test(v.name) && v.value) homes.add(v.value.replace(/[\\/]+$/, ''))
    }
  }
  return [...homes]
}

/** Java homes behind `java` on the PATH (Oracle's javapath links, distro alternatives, shims). */
export function pathJdks(): string[] {
  const out: string[] = []
  for (const dir of userEnv('PATH').split(path.delimiter)) {
    if (!dir) continue
    const java = path.join(dir, WINDOWS ? 'java.exe' : 'java')
    if (existsSync(java)) out.push(path.dirname(path.dirname(java)))
  }
  return out
}

/**
 * The proxy for HTTPS downloads: HTTPS_PROXY / ALL_PROXY / HTTP_PROXY as the person set them, else
 * (Windows) the system proxy from Internet Options. Null for a direct connection.
 */
export function systemProxy(): string | null {
  for (const name of ['HTTPS_PROXY', 'ALL_PROXY', 'HTTP_PROXY']) {
    const value = userEnv(name)
    if (value) return value
  }
  if (!WINDOWS) return null
  const settings = parseReg(run(regExe(), ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings']))
  const enabled = settings.find((v) => v.name === 'ProxyEnable')?.value
  const server = settings.find((v) => v.name === 'ProxyServer')?.value
  if (!server || !enabled || parseInt(enabled, 16) === 0) return null
  // `host:port`, or per protocol: `http=host:port;https=host:port`.
  const https = /(?:^|;)https=([^;]+)/.exec(server)?.[1] ?? (server.includes('=') ? /(?:^|;)http=([^;]+)/.exec(server)?.[1] : server)
  return https ?? null
}

/** NO_PROXY as set (or the Windows bypass list). */
export function noProxy(): string[] {
  const value = userEnv('NO_PROXY')
  if (value) return value.split(/[,\s]+/).filter(Boolean)
  if (!WINDOWS) return []
  const override = parseReg(run(regExe(), ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings', '/v', 'ProxyOverride']))[0]?.value ?? ''
  return override.split(';').map((s) => s.trim().replace(/^\*\./, '.')).filter((s) => s && s !== '<local>')
}
