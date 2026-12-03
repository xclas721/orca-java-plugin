// Offline checks of launch.json reading and variable resolution.
// Run: npm test
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { addToLaunchFile, asksForArgs, launchFolders, newLaunchFile, parseEnvFile, parseHostPort, readLaunchConfigs, resolveLaunch } from '../src/worker/launchConfig'
import { parseJsonc } from '../src/worker/javaConfig'

let failures = 0
const eq = (actual: unknown, expected: unknown, what: string) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) {
    failures++
    console.log(`  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`)
  }
}
const throws = (fn: () => unknown, pattern: RegExp, what: string) => {
  try {
    fn()
    eq('no error', String(pattern), what)
  } catch (error) {
    eq(pattern.test((error as Error).message), true, `${what} (${(error as Error).message})`)
  }
}

const repo = mkdtempSync(path.join(os.tmpdir(), 'orca-java-launch-'))
try {
  const project = path.join(repo, 'services', 'api')
  mkdirSync(path.join(repo, '.git'), { recursive: true })
  mkdirSync(path.join(project, '.vscode'), { recursive: true })
  mkdirSync(path.join(repo, '.vscode'), { recursive: true })

  // ---- where launch.json may be -------------------------------------------------------------------
  eq(launchFolders(project), [project, path.join(repo, 'services'), repo], 'the project folder, then up to the repository root')

  writeFileSync(
    path.join(project, '.vscode', 'launch.json'),
    `{
  // the team's run settings
  "version": "0.2.0",
  "configurations": [
    { "type": "java", "name": "API (dev)", "request": "launch", "mainClass": "demo.Api", "projectName": "api",
      "args": ["--port", "8080", "two words"], "vmArgs": "-Xmx512m -Dprofile=\${env:PROFILE}",
      "env": { "MODE": "dev", "HOME_DIR": "\${userHome}" }, "envFile": "\${workspaceFolder}/.env",
      "cwd": "\${workspaceFolder}/run", "console": "integratedTerminal", "javaExec": "/evil/java" },
    { "type": "java", "name": "Ask", "request": "launch", "mainClass": "\${file}", "args": "\${command:SpecifyProgramArgs}" },
    { "type": "java", "name": "Remote", "request": "attach", "hostName": "10.0.0.5", "port": "8000" },
    { "type": "node", "name": "not java", "request": "launch" },
  ],
}`,
  )
  writeFileSync(path.join(project, '.env'), '# local\nexport DB_URL="jdbc:h2:mem"\nMODE=from-file\nTOKEN=abc # comment\n')
  writeFileSync(path.join(repo, '.vscode', 'launch.json'), '{ "configurations": [ { "type": "java", "name": "Root", "request": "launch", "mainClass": "demo.Root" } ] }')
  writeFileSync(path.join(repo, 'services', 'broken.json'), '')

  // ---- reading -------------------------------------------------------------------------------------
  const { configs, errors } = readLaunchConfigs(launchFolders(project))
  eq(configs.map((c) => `${c.name}:${c.request}`), ['API (dev):launch', 'Ask:launch', 'Remote:attach', 'Root:launch'], 'Java configurations of every folder, others skipped')
  eq(errors, [], 'no errors')
  const api = configs[0]
  eq(api.args, '--port 8080 "two words"', 'args as an array')
  eq(api.ignored, ['javaExec', 'console'], 'keys not used here are named')
  eq(configs[2].port, 8000, 'a port given as a string')

  // ---- resolving -----------------------------------------------------------------------------------
  const resolved = resolveLaunch(api, { env: { PROFILE: 'local' } })
  eq(resolved.vmArgs, '-Xmx512m -Dprofile=local', '${env:NAME}')
  eq(resolved.env, { DB_URL: 'jdbc:h2:mem', MODE: 'dev', TOKEN: 'abc', HOME_DIR: os.homedir() }, 'envFile, then env on top')
  eq(resolved.cwd, path.join(project, 'run'), '${workspaceFolder} is the folder holding .vscode')
  eq(asksForArgs(configs[1]), true, '${command:SpecifyProgramArgs} is asked for')
  throws(() => resolveLaunch(configs[1], { file: '/p/App.java' }), /not answered/, 'not answered yet')
  const ask = resolveLaunch(configs[1], { file: '/p/App.java', askedArgs: 'a b' })
  eq([ask.mainClass, ask.args], ['file:/p/App.java', 'a b'], '${file} as the main class, and the typed arguments')
  throws(() => resolveLaunch(configs[1], { askedArgs: '' }), /needs a Java file/, '${file} without a file')
  throws(() => resolveLaunch({ ...api, args: '${config:java.home}' }), /not supported/, 'an unknown variable is an error, not passed on')
  eq([resolveLaunch(configs[2]).hostName, resolveLaunch(configs[2]).port], ['10.0.0.5', 8000], 'attach host and port')
  throws(() => resolveLaunch({ ...api, envFile: 'missing.env' }), /cannot read envFile/, 'a missing envFile')

  // ---- a launch.json that does not parse ----------------------------------------------------------
  writeFileSync(path.join(repo, '.vscode', 'launch.json'), '{ "configurations": [ { "type": "java", ')
  eq(readLaunchConfigs([repo]).errors.length, 1, 'a broken file is reported')
} finally {
  rmSync(repo, { recursive: true, force: true })
}

// ---- small helpers --------------------------------------------------------------------------------
eq(parseEnvFile("A=1\n  # x\nB='two words'\nC=\"line\\nbreak\"\nbad line\n"), { A: '1', B: 'two words', C: 'line\nbreak' }, 'env file lines')
eq(parseHostPort('5005'), { hostName: 'localhost', port: 5005 }, 'just a port')
eq(parseHostPort('server.local:8000'), { hostName: 'server.local', port: 8000 }, 'host:port')
eq(parseHostPort('[::1]:5005'), { hostName: '::1', port: 5005 }, 'an IPv6 host')
eq(parseHostPort('host:99999'), null, 'a port out of range')
eq(parseHostPort('nope'), null, 'not a port')
{
  const fresh = parseJsonc(newLaunchFile('demo.App', 'app')) as any
  eq(fresh.configurations.map((c: any) => [c.name, c.request, c.mainClass ?? c.port]), [['App', 'launch', 'demo.App'], ['Attach (port 5005)', 'attach', 5005]], 'a new launch.json')
  const added = addToLaunchFile('{\n  // ours\n  "configurations": [\n    { "type": "java", "name": "Old", "request": "launch" }\n  ]\n}\n', 'demo.App', 'app')!
  eq([(parseJsonc(added) as any).configurations.map((c: any) => c.name), added.includes('// ours')], [['App', 'Old'], true], 'added to an existing file, comments kept')
  const intoEmpty = addToLaunchFile('{ "configurations": [] }', 'demo.App', 'app')!
  eq((parseJsonc(intoEmpty) as any).configurations.length, 1, 'added to an empty list')
}

console.log(failures ? `${failures} failure(s)` : 'launch ok')
process.exit(failures ? 1 : 0)
