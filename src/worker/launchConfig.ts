// Java launch configurations from `.vscode/launch.json`, the file VS Code's Java debugger reads, so a
// team that keeps run settings in the repository gets the same arguments, VM options and environment.
//
// Read: type "java" with request "launch" (mainClass, projectName, args, vmArgs, env, envFile, cwd,
// stopOnEntry, shortenCommandLine, encoding) or "attach" (hostName, port, timeout, projectName).
// Variables: ${workspaceFolder} (the folder holding .vscode), ${workspaceFolderBasename}, ${file},
// ${fileBasename}, ${fileBasenameNoExtension}, ${fileDirname}, ${userHome}, ${env:NAME},
// ${pathSeparator}, and ${command:SpecifyProgramArgs} (asked for when it runs).
// Not taken from the file: javaExec (the project's own JDK is used), preLaunchTask (no VS Code tasks
// here), console (output always goes to the run panel, which also takes input).

import { existsSync, readFileSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseJsonc, splitArgs } from './javaConfig'
export { parseHostPort } from '../hostPort'

export const LAUNCH_FILE = path.join('.vscode', 'launch.json')
export const ASK_ARGS = '${command:SpecifyProgramArgs}'

export type LaunchConfig = {
  name: string
  request: 'launch' | 'attach'
  /** The folder holding `.vscode` (`${workspaceFolder}`). */
  folder: string
  file: string
  mainClass?: string
  projectName?: string
  args?: string
  vmArgs?: string
  env?: Record<string, string>
  envFile?: string
  cwd?: string
  stopOnEntry?: boolean
  shortenCommandLine?: string
  encoding?: string
  hostName?: string
  port?: number
  timeout?: number
  /** Keys present but not used here, to tell the user. */
  ignored: string[]
}

export type Resolved = {
  mainClass?: string
  projectName?: string
  args: string
  vmArgs: string
  env: Record<string, string>
  cwd: string
  stopOnEntry: boolean
  shortenCommandLine?: string
  encoding?: string
  hostName: string
  port: number
  timeout: number
}

const IGNORED = ['javaExec', 'preLaunchTask', 'postDebugTask', 'console', 'classPaths', 'modulePaths', 'sourcePaths', 'vmArgsFile', 'internalConsoleOptions']

/** One string from the string-or-array forms launch.json allows. */
const joined = (value: unknown): string | undefined => (typeof value === 'string' ? value : Array.isArray(value) ? value.map((v) => (/\s/.test(String(v)) && !/^".*"$/.test(String(v)) ? `"${String(v)}"` : String(v))).join(' ') : undefined)

/** The folders that may hold `.vscode/launch.json` for a project: its own, then up to the repository root. */
export function launchFolders(root: string): string[] {
  const folders: string[] = []
  let dir = path.resolve(root)
  for (let i = 0; i < 4; i++) {
    folders.push(dir)
    if (existsSync(path.join(dir, '.git'))) break
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return folders
}

/** The Java configurations of `<folder>/.vscode/launch.json` for each folder; `errors` for files that do not parse. */
export function readLaunchConfigs(folders: string[]): { configs: LaunchConfig[]; errors: string[] } {
  const configs: LaunchConfig[] = []
  const errors: string[] = []
  for (const folder of folders) {
    const file = path.join(folder, LAUNCH_FILE)
    let text: string
    try {
      if (!statSync(file).isFile()) continue
      text = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    let parsed: any
    try {
      parsed = parseJsonc(text)
    } catch (error) {
      errors.push(`${file}: ${(error as Error).message}`)
      continue
    }
    const list = Array.isArray(parsed?.configurations) ? parsed.configurations : []
    for (const raw of list) {
      if (!raw || typeof raw !== 'object' || raw.type !== 'java' || (raw.request !== 'launch' && raw.request !== 'attach')) continue
      const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : raw.request === 'attach' ? 'Attach' : String(raw.mainClass ?? 'Java')
      const env = raw.env && typeof raw.env === 'object' && !Array.isArray(raw.env) ? Object.fromEntries(Object.entries(raw.env).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => [k, String(v)])) : undefined
      configs.push({
        name,
        request: raw.request,
        folder,
        file,
        ...(typeof raw.mainClass === 'string' && raw.mainClass.trim() ? { mainClass: raw.mainClass.trim() } : {}),
        ...(typeof raw.projectName === 'string' && raw.projectName.trim() ? { projectName: raw.projectName.trim() } : {}),
        ...(joined(raw.args) !== undefined ? { args: joined(raw.args) } : {}),
        ...(joined(raw.vmArgs) !== undefined ? { vmArgs: joined(raw.vmArgs) } : {}),
        ...(env ? { env } : {}),
        ...(typeof raw.envFile === 'string' ? { envFile: raw.envFile } : {}),
        ...(typeof raw.cwd === 'string' ? { cwd: raw.cwd } : {}),
        ...(typeof raw.stopOnEntry === 'boolean' ? { stopOnEntry: raw.stopOnEntry } : {}),
        ...(typeof raw.shortenCommandLine === 'string' ? { shortenCommandLine: raw.shortenCommandLine } : {}),
        ...(typeof raw.encoding === 'string' ? { encoding: raw.encoding } : {}),
        ...(typeof raw.hostName === 'string' ? { hostName: raw.hostName } : {}),
        ...(raw.port !== undefined && Number.isFinite(Number(raw.port)) ? { port: Number(raw.port) } : {}),
        ...(Number.isFinite(Number(raw.timeout)) && raw.timeout !== undefined ? { timeout: Number(raw.timeout) } : {}),
        ignored: IGNORED.filter((key) => key in raw && !(key === 'console' && raw.console === 'internalConsole')),
      })
    }
  }
  return { configs, errors }
}

/** `KEY=value` lines (`#` comments, optional quotes, `export ` prefix), as VS Code's Java debugger reads an envFile. */
export function parseEnvFile(text: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([\w.-]+)\s*=\s*(.*?)\s*$/.exec(line)
    if (!m || line.trimStart().startsWith('#')) continue
    let value = m[2]
    if (/^"[\s\S]*"$/.test(value)) value = value.slice(1, -1).replace(/\\n/g, '\n').replace(/\\"/g, '"')
    else if (/^'[\s\S]*'$/.test(value)) value = value.slice(1, -1)
    else value = value.replace(/\s+#.*$/, '')
    env[m[1]] = value
  }
  return env
}

export type ResolveContext = {
  /** The file of the tab that started it (`${file}`). */
  file?: string
  env?: NodeJS.ProcessEnv
  /** What the user typed for ${command:SpecifyProgramArgs}. */
  askedArgs?: string
  readFile?: (file: string) => string
}

/** Fills in the variables. Throws with a readable message for one it does not know or cannot fill. */
export function resolveLaunch(config: LaunchConfig, context: ResolveContext = {}): Resolved {
  const env = context.env ?? process.env
  const file = context.file
  const fill = (value: string | undefined, what: string): string | undefined => {
    if (value === undefined) return undefined
    return value.replace(/\$\{([^}]+)\}/g, (whole, name: string) => {
      const needFile = () => {
        if (!file) throw new Error(`${config.name}: ${whole} in ${what} needs a Java file open`)
        return file
      }
      switch (name) {
        case 'workspaceFolder':
        case 'workspaceRoot':
          return config.folder
        case 'workspaceFolderBasename':
          return path.basename(config.folder)
        case 'file':
          return needFile()
        case 'fileBasename':
          return path.basename(needFile())
        case 'fileBasenameNoExtension':
          return path.basename(needFile()).replace(/\.[^.]*$/, '')
        case 'fileDirname':
          return path.dirname(needFile())
        case 'userHome':
          return os.homedir()
        case 'pathSeparator':
          return path.sep
        case 'command:SpecifyProgramArgs':
          if (context.askedArgs === undefined) throw new Error(`${config.name}: ${whole} was not answered`)
          return context.askedArgs
        default: {
          const m = /^env:(.+)$/.exec(name)
          if (m) return env[m[1]] ?? (process.platform === 'win32' ? Object.entries(env).find(([k]) => k.toLowerCase() === m[1].toLowerCase())?.[1] : undefined) ?? ''
          throw new Error(`${config.name}: ${whole} in ${what} is not supported here`)
        }
      }
    })
  }
  let mainClass = fill(config.mainClass, 'mainClass')
  // VS Code's Java debugger takes a file path as mainClass too ("${file}"): run that file's class.
  if (mainClass && /\.java$/i.test(mainClass)) mainClass = `file:${mainClass}`
  const fromFile: Record<string, string> = {}
  if (config.envFile) {
    const envFile = path.resolve(config.folder, fill(config.envFile, 'envFile')!)
    try {
      Object.assign(fromFile, parseEnvFile((context.readFile ?? ((f: string) => readFileSync(f, 'utf8')))(envFile)))
    } catch (error) {
      throw new Error(`${config.name}: cannot read envFile ${envFile} (${(error as Error).message})`)
    }
  }
  const own = Object.fromEntries(Object.entries(config.env ?? {}).map(([k, v]) => [k, fill(v, `env.${k}`) ?? '']))
  const cwd = fill(config.cwd, 'cwd')
  return {
    ...(mainClass ? { mainClass } : {}),
    ...(config.projectName ? { projectName: fill(config.projectName, 'projectName') } : {}),
    args: fill(config.args, 'args') ?? '',
    vmArgs: fill(config.vmArgs, 'vmArgs') ?? '',
    // The env entries win over the envFile.
    env: { ...fromFile, ...own },
    cwd: cwd ? path.resolve(config.folder, cwd) : config.folder,
    stopOnEntry: config.stopOnEntry === true,
    ...(config.shortenCommandLine ? { shortenCommandLine: config.shortenCommandLine } : {}),
    ...(config.encoding ? { encoding: config.encoding } : {}),
    hostName: fill(config.hostName, 'hostName') || 'localhost',
    port: config.port ?? 5005,
    timeout: config.timeout ?? 30_000,
  }
}

/** Does running it need the program arguments asked for first? */
export const asksForArgs = (config: LaunchConfig) => (config.args ?? '').includes(ASK_ARGS)

/** The text of a new launch.json with one configuration for `mainClass` (and an attach one). */
export function newLaunchFile(mainClass: string, projectName: string): string {
  const config = {
    version: '0.2.0',
    configurations: [
      { type: 'java', name: mainClass.split('.').pop(), request: 'launch', mainClass, projectName, args: '', vmArgs: '', env: {} },
      { type: 'java', name: 'Attach (port 5005)', request: 'attach', hostName: 'localhost', port: 5005 },
    ],
  }
  return `${JSON.stringify(config, null, 2)}\n`
}

/** Adds a configuration for `mainClass` to an existing launch.json's text, keeping the rest as written when it can. */
export function addToLaunchFile(text: string, mainClass: string, projectName: string): string | null {
  const entry = JSON.stringify({ type: 'java', name: mainClass.split('.').pop(), request: 'launch', mainClass, projectName, args: '', vmArgs: '', env: {} }, null, 2).replace(/\n/g, '\n    ')
  const m = /"configurations"\s*:\s*\[/.exec(text)
  if (!m) return null
  const at = m.index + m[0].length
  const rest = text.slice(at)
  const empty = /^\s*\]/.test(rest)
  return `${text.slice(0, at)}\n    ${entry}${empty ? `\n  ${rest.trimStart()}` : `,${rest}`}`
}

export { splitArgs }
