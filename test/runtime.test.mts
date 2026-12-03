// Offline checks of runtime selection: Lombok versions declared in build files, the choice between
// the project's Lombok and the bundled one, and which JDK serves each Java version.
// Run: npm test
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { TrustStore } from '../src/worker/trust'
import { forProject, type BaseRuntime } from '../src/worker/runtime'
import os from 'node:os'
import { setLocale } from '../src/i18n'
import path from 'node:path'
import { buildRuntimes, detectJdks, type Jdk } from '../src/worker/jdks'
import { chooseLombok, declaredLombokVersions, MIN_PROJECT_LOMBOK } from '../src/worker/lombok'

// The texts checked below are the Traditional Chinese ones.
setLocale('zh-TW')
let failures = 0
const check = (ok: unknown, what: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) failures++
}
const eq = (actual: unknown, expected: unknown, what: string) => check(JSON.stringify(actual) === JSON.stringify(expected), `${what}: ${JSON.stringify(actual)}`)

const scratch = mkdtempSync(path.join(os.tmpdir(), 'orca-java-runtime-'))
const project = (name: string, files: Record<string, string>) => {
  const root = path.join(scratch, name)
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  return root
}

try {
  eq(
    declaredLombokVersions(project('maven-property', {
      'pom.xml': `<project><properties><lombok.version>1.18.34</lombok.version></properties><dependencies>
        <dependency><groupId>org.projectlombok</groupId><artifactId>lombok</artifactId><version>\${lombok.version}</version></dependency>
        <dependency><groupId>junit</groupId><artifactId>junit</artifactId><version>4.13</version></dependency></dependencies></project>`,
    })),
    ['1.18.34'],
    'Maven dependency with a property',
  )
  eq(
    declaredLombokVersions(project('maven-modules', {
      'pom.xml': '<project><properties><lombok.version>1.18.30</lombok.version></properties></project>',
      'core/pom.xml': `<project><build><plugins><plugin><configuration><annotationProcessorPaths>
        <path><groupId>org.projectlombok</groupId><artifactId>lombok</artifactId><version>\${lombok.version}</version></path>
        </annotationProcessorPaths></configuration></plugin></plugins></build></project>`,
    })),
    ['1.18.30'],
    'annotationProcessorPaths in a module, property in the parent',
  )
  eq(declaredLombokVersions(project('spring', { 'pom.xml': '<project><properties><lombok.version>1.18.36</lombok.version></properties></project>' })), ['1.18.36'], 'Spring Boot style lombok.version alone')
  eq(declaredLombokVersions(project('maven-none', { 'pom.xml': '<project><dependencies></dependencies></project>' })), [], 'no Lombok')
  eq(
    declaredLombokVersions(project('gradle', { 'build.gradle': "dependencies {\n compileOnly 'org.projectlombok:lombok:1.18.32'\n annotationProcessor \"org.projectlombok:lombok:1.18.32\"\n}" })),
    ['1.18.32'],
    'Gradle coordinates',
  )
  eq(
    declaredLombokVersions(project('gradle-catalog', {
      'build.gradle.kts': 'dependencies { compileOnly(libs.lombok) }',
      'gradle/libs.versions.toml': '[versions]\nlombok = "1.18.38"\n\n[libraries]\nlombok = { module = "org.projectlombok:lombok", version.ref = "lombok" }\n',
    })),
    ['1.18.38'],
    'Gradle version catalog',
  )
  eq(
    declaredLombokVersions(project('gradle-props', { 'gradle.properties': 'lombokVersion=1.18.40\n', 'build.gradle': 'dependencies { compileOnly "org.projectlombok:lombok:$lombokVersion" }' })),
    ['1.18.40'],
    'Gradle property from gradle.properties',
  )
  eq(declaredLombokVersions(project('freefair', { 'build.gradle': 'plugins { id "io.freefair.lombok" version "8.6" }\nlombok { version = "1.18.42" }' })), ['1.18.42'], 'io.freefair.lombok version')

  const bundled = { jar: '/bundled/lombok-1.18.48.jar', version: '1.18.48' }
  const old = chooseLombok(project('old', { 'pom.xml': '<project><dependencies><dependency><groupId>org.projectlombok</groupId><artifactId>lombok</artifactId><version>1.18.4</version></dependency></dependencies></project>' }), '', bundled)
  check(old.source === 'bundled' && old.note?.includes(MIN_PROJECT_LOMBOK), `too old project Lombok falls back to the bundled one (${old.note})`)
  const none = chooseLombok(project('plain', { 'pom.xml': '<project/>' }), '', bundled)
  eq(none.source, 'bundled', 'no declared Lombok: bundled')
  eq(chooseLombok(scratch, 'off', bundled).source, 'off', 'setting "off"')
  const missing = chooseLombok(project('uncached', { 'pom.xml': '<project><dependencies><dependency><groupId>org.projectlombok</groupId><artifactId>lombok</artifactId><version>1.18.999</version></dependency></dependencies></project>' }), '', bundled)
  check(missing.source === 'bundled' && missing.note?.includes('快取'), 'declared but not downloaded: bundled')
  const fixture = chooseLombok(path.resolve('test/fixtures/sample-maven'), '', bundled)
  console.log(`     fixture: ${fixture.source} ${fixture.version} ${fixture.jar}${fixture.note ? ' ' + fixture.note : ''}`)
  eq(chooseLombok(path.resolve('test/fixtures/sample-maven'), '', bundled, false), { jar: bundled.jar, version: bundled.version, source: 'bundled' }, 'a project not trusted: the bundled Lombok, never its own')

  // Trust decisions: the nearest folder that has one decides; a broken file means no decisions.
  const trustFile = path.join(scratch, 'state', 'trust.json')
  const store = new TrustStore(trustFile)
  const repo = path.join(scratch, 'repo')
  eq(store.get(path.join(repo, 'app')), 'unknown', 'trust: nothing decided')
  store.set(repo, true)
  eq(store.get(path.join(repo, 'app')), 'trusted', 'trust: a folder below a trusted one')
  eq(store.get(path.join(scratch, 'repo-other')), 'unknown', 'trust: a sibling with the same prefix is not covered')
  store.set(path.join(repo, 'vendor'), false)
  eq(store.get(path.join(repo, 'vendor', 'lib')), 'untrusted', 'trust: the nearest decision wins')
  store.set(repo, false)
  eq([store.get(repo), JSON.parse(readFileSync(trustFile, 'utf8')).folders.length], ['untrusted', 2], 'trust: deciding again replaces the decision')
  writeFileSync(trustFile, '{ broken')
  eq(store.get(repo), 'unknown', 'trust: a broken file: nothing decided')

  // A project not trusted: the syntax server, without its settings file or its Lombok.
  const base = {
    lightweight: false,
    sharedConfig: '/jdtls/config_win',
    configDir: '/state/config/x',
    syntaxConfig: { sharedConfig: '/jdtls/config_ss_win', configDir: '/state/config/x-ss' },
    bundles: ['/debug.jar'],
    useProjectSettings: true,
    lombokSetting: '',
    bundledLombok: bundled,
  } as unknown as BaseRuntime
  const withSettings = project('with-settings', { '.vscode/settings.json': '{ "java.format.settings.url": "fmt.xml" }' })
  const open = forProject(base, withSettings, false)
  eq([open.lightweight, open.untrusted, open.bundles, open.sharedConfig, open.configDir, open.project.count, open.lombok.source], [true, true, [], '/jdtls/config_ss_win', '/state/config/x-ss', 0, 'bundled'], 'not trusted: syntax server, no bundles, no project settings, bundled Lombok')
  const full = forProject(base, withSettings, true)
  eq([full.lightweight, !!full.untrusted, full.bundles.length, full.project.count], [false, false, 1, 1], 'trusted: full launch with the project settings')

  const jdk = (major: number, version: string, extra: Partial<Jdk> = {}): Jdk => ({ home: `/jdk-${version}`, version, major, name: major <= 8 ? `JavaSE-1.${major}` : `JavaSE-${major}`, sources: false, compiler: true, debugger: true, ...extra })
  eq(
    buildRuntimes([jdk(17, '17.0.1')], [jdk(17, '17.0.12', { sources: true }), jdk(21, '21.0.3'), jdk(21, '21.0.5'), jdk(8, '1.8.0_402'), jdk(21, '21.0.9', { compiler: false })], jdk(21, '21.0.3')),
    [
      { name: 'JavaSE-1.8', path: '/jdk-1.8.0_402' },
      { name: 'JavaSE-17', path: '/jdk-17.0.1' },
      { name: 'JavaSE-21', path: '/jdk-21.0.3', default: true },
    ],
    'runtimes: listed JDK and default win, JRE loses, one per version',
  )
  const found = detectJdks()
  console.log(`     JDKs on this machine: ${found.map((j) => `${j.name} ${j.version}${j.sources ? ' +src' : ''} ${j.home}`).join(' | ') || 'none'}`)
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
console.log(failures ? `${failures} failure(s)` : 'runtime ok')
process.exit(failures ? 1 : 0)
