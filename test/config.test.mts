// Offline checks of the java.* settings layers (plugin settings, the project's .vscode/settings.json)
// and of the Change Signature text form.
// Run: npm test
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { languageOf, messages, setLocale, t } from '../src/i18n'
import path from 'node:path'
import { deepMerge, javaTree, parseJsonc, readProjectJava, splitArgs, userJava } from '../src/worker/javaConfig'
import { buildCommand, detectBuild, moduleGoals, validGoals } from '../src/worker/buildTool'
import { formatSignature, parseSignature } from '../src/editor/signature'

let failures = 0
const say = (ok: unknown, what: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) failures++
}

// ---- languages -------------------------------------------------------------------------------
{
  const M = messages({ moved: { en: 'Moved {0} to {1}', zh: '已把 {0} 移到 {1}' }, plain: { en: 'Ready', zh: '就緒' } })
  for (const [tag, wanted] of [['zh-TW', 'zh'], ['zh', 'zh'], ['zh-Hant-HK', 'zh'], ['zh_CN', 'zh'], ['en-US', 'en'], ['ja', 'en'], ['zhx', 'en'], ['', 'en'], [undefined, 'en']] as const) {
    say(languageOf(tag) === wanted, `locale ${JSON.stringify(tag)} reads ${wanted}`)
  }
  setLocale('en-GB')
  say(t(M.moved, 'A', 'B') === 'Moved A to B' && t(M.plain) === 'Ready', 'English text with arguments')
  say(t(M.moved, 'A') === 'Moved A to {1}', 'a missing argument leaves its placeholder')
  setLocale('zh-TW')
  say(t(M.moved, 'A', 'B') === '已把 A 移到 B', 'Chinese text with arguments')
}
// The texts checked below are the Traditional Chinese ones.
setLocale('zh-TW')
const check = (ok: unknown, what: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) failures++
}
const eq = (actual: unknown, expected: unknown, what: string) => check(JSON.stringify(actual) === JSON.stringify(expected), `${what}: ${JSON.stringify(actual)}`)

eq(parseJsonc('{\n  // note\n  "a": "x // not a comment", /* b */ "c": [1, 2, ],\n}'), { a: 'x // not a comment', c: [1, 2] }, 'JSONC: comments and trailing commas')
eq(parseJsonc('{"a": "quote \\" , }"}'), { a: 'quote " , }' }, 'JSONC: escapes inside strings')

eq(
  javaTree({ 'java.format.settings.url': 'fmt.xml', java: { completion: { importOrder: ['java', 'com'] } }, 'editor.tabSize': 2, 'java.cleanup.actions': { a: true } }).tree,
  { java: { format: { settings: { url: 'fmt.xml' } }, completion: { importOrder: ['java', 'com'] }, cleanup: { actions: { a: true } } } },
  'dotted and nested java.* keys become one tree; other settings are ignored',
)

eq(deepMerge({ java: { a: { b: 1, c: [1] }, d: 1 } }, { java: { a: { c: [2] } } }, { java: { d: null } }), { java: { a: { b: 1, c: [2] }, d: null } }, 'merge: objects by key, arrays replaced')

const warnings: string[] = []
eq(
  userJava({ formatterUrl: ' fmt.xml ', nullAnalysis: 'automatic', importExclusions: '**/examples/**\n# note\n**/gen/**', implementationsCodeLens: 'types', inlayParameterNames: 'bogus', advancedSettings: '{ "java.codeGeneration.useBlocks": true, "java.home": "/x" }' }, ['**/node_modules/**'], warnings).java,
  {
    format: { settings: { url: 'fmt.xml' } },
    compile: { nullAnalysis: { mode: 'automatic' } },
    import: { exclusions: ['**/node_modules/**', '**/examples/**', '**/gen/**'] },
    implementationCodeLens: 'types',
    implementationsCodeLens: { enabled: true },
    codeGeneration: { useBlocks: true },
  },
  'plugin settings → java.*',
)
eq(warnings, [], 'no warnings for valid settings')
userJava({ advancedSettings: '{ nope' }, [], warnings)
check(warnings.length === 1 && warnings[0].includes('JSON'), `bad advanced JSON is reported: ${warnings[0]}`)

const scratch = mkdtempSync(path.join(os.tmpdir(), 'orca-java-config-'))
try {
  eq(readProjectJava(scratch).file, null, 'no .vscode/settings.json')
  mkdirSync(path.join(scratch, '.vscode'))
  writeFileSync(
    path.join(scratch, '.vscode', 'settings.json'),
    '{ "java.format.settings.url": ".settings/fmt.xml", "java.jdt.ls.vmargs": "-Xmx9g", "java.configuration.runtimes": [], "java.import.gradle.wrapper.enabled": false, "java.import.gradle.enabled": false, }',
  )
  const project = readProjectJava(scratch)
  eq(project.tree, { java: { format: { settings: { url: '.settings/fmt.xml' } }, import: { gradle: { enabled: false } } } }, 'project settings: java.* kept')
  eq(project.skipped, ['java.jdt.ls.vmargs', 'java.configuration.runtimes', 'java.import.gradle.wrapper.enabled'], 'project settings: machine-specific keys refused')
  writeFileSync(path.join(scratch, '.vscode', 'settings.json'), '{ "java.format.settings.url": "https://example.com/fmt.xml", "java.settings.url": "file:///tmp/s.prefs" }')
  eq(readProjectJava(scratch).skipped, ['java.format.settings.url'], 'project settings: a formatter file on the web refused, a local one kept')
  writeFileSync(path.join(scratch, '.vscode', 'settings.json'), '{ broken')
  check(readProjectJava(scratch).error, 'broken project settings are reported, not thrown')
} finally {
  rmSync(scratch, { recursive: true, force: true })
}

eq(splitArgs(' -XX:+UseG1GC  "-Dpath=C:\\with space" -Dname="some value" \'-Dq=a b\' '), ['-XX:+UseG1GC', '-Dpath=C:\\with space', '-Dname=some value', '-Dq=a b'], 'JVM arguments split with quotes')
eq(splitArgs(''), [], 'no JVM arguments')

const signature = formatSignature('public', 'Map<String, Integer>', 'count', [{ type: 'List<String>', name: 'words' }, { type: 'int', name: 'min' }], ['IOException'])
eq(signature, 'public Map<String, Integer> count(List<String> words, int min) throws IOException', 'signature as text')
eq(parseSignature(signature), { modifier: 'public', returnType: 'Map<String, Integer>', name: 'count', parameters: [{ type: 'List<String>', name: 'words' }, { type: 'int', name: 'min' }], exceptions: ['IOException'] }, 'signature parses back')
eq(
  parseSignature('String greet(int times, Map<String, List<Integer>> extra = Map.of(), Person person)'),
  { modifier: '', returnType: 'String', name: 'greet', parameters: [{ type: 'int', name: 'times' }, { type: 'Map<String, List<Integer>>', name: 'extra', defaultValue: 'Map.of()' }, { type: 'Person', name: 'person' }], exceptions: [] },
  'reordered parameters, a new one with a default value, package visibility',
)
eq(parseSignature('void run()'), { modifier: '', returnType: 'void', name: 'run', parameters: [], exceptions: [] }, 'no parameters')
for (const bad of ['greet(int a)', 'void greet(int)', 'void greet(int a, int a)', 'void greet(int a) oops', 'void greet(int a']) eq(parseSignature(bad), null, `rejected: ${bad}`)

// ---- Maven / Gradle command lines ----------------------------------------------------------
{
  const top = mkdtempSync(path.join(os.tmpdir(), 'orca-java-build-'))
  try {
    const maven = path.join(top, 'services', 'api')
    mkdirSync(maven, { recursive: true })
    writeFileSync(path.join(maven, 'pom.xml'), '<project><build><plugins><plugin><artifactId>spring-boot-maven-plugin</artifactId></plugin></plugins></build></project>')
    writeFileSync(path.join(top, 'mvnw'), '')
    writeFileSync(path.join(top, 'mvnw.cmd'), '')
    const info = detectBuild(maven)!
    check(info.tool === 'maven' && info.wrapper && info.goals[0].goals === 'spring-boot:run', 'Maven project with a wrapper above it and Spring Boot')
    eq(buildCommand(info, ' clean install ', top, process.platform), process.platform === 'win32' ? '.\\mvnw.cmd -f services\\api\\pom.xml clean install' : './mvnw -f services/api/pom.xml clean install', 'wrapper from the workspace root, module by -f')
    eq(buildCommand(info, 'test', maven, process.platform), 'mvn test', 'a wrapper outside the terminal folder is not used')
    const gradle = path.join(top, 'my app')
    mkdirSync(gradle)
    writeFileSync(path.join(gradle, 'build.gradle.kts'), 'plugins { application }')
    const g = detectBuild(gradle)!
    check(g.tool === 'gradle' && !g.wrapper && g.goals[0].goals === 'run', 'Gradle project without a wrapper, application plugin')
    eq(buildCommand(g, 'build', top, process.platform), 'gradle -p "my app" build', 'a folder with a space is quoted')
    eq(buildCommand(g, 'dependencyInsight --dependency a.b:c -Dx=1.0', top, 'win32'), 'gradle -p "my app" dependencyInsight --dependency a.b:c "-Dx=1.0"', 'Windows: a dash argument with a dot is quoted for PowerShell')
    eq(buildCommand(g, 'test -Dx=1.0', top, 'linux').endsWith('test -Dx=1.0'), true, 'elsewhere: left as it is')
    eq(detectBuild(top), null, 'no build file')
    for (const bad of ['', 'test; rm -rf .', 'test && x', 'a | b', 'x `y`', '$(x)', 'a\nb']) check(!validGoals(bad), `refused goals: ${JSON.stringify(bad)}`)
    for (const good of ['clean install -DskipTests', ':app:test --tests "*Greeter*"', '-Pprod -Dkey=value verify']) check(validGoals(good), `accepted goals: ${good}`)

    // Multi-module builds.
    const parent = path.join(top, 'parent')
    mkdirSync(path.join(parent, 'services'), { recursive: true })
    writeFileSync(path.join(parent, 'pom.xml'), '<project><modules><module>core</module><!-- <module>old</module> --><module>services</module></modules></project>')
    writeFileSync(path.join(parent, 'services', 'pom.xml'), '<project><modules><module>api</module></modules></project>')
    eq(detectBuild(parent)!.modules, ['core', 'services', 'services/api'], 'Maven modules, nested ones too, commented-out ones not')
    eq(moduleGoals('maven', 'clean install', 'services/api'), 'clean install -pl services/api -am', 'Maven: one module and what it needs')
    const multi = path.join(top, 'multi')
    mkdirSync(multi)
    writeFileSync(path.join(multi, 'settings.gradle.kts'), ['rootProject.name = "x"', 'include(":app", "lib")', '// include("old")', "include ':services:web'", ''].join('\n'))
    eq(detectBuild(multi)!.modules, [':app', ':lib', ':services:web'], 'Gradle projects from settings.gradle.kts')
    eq(moduleGoals('gradle', 'clean build --info', ':app'), ':app:clean :app:build --info', 'Gradle: tasks of one project, flags kept')
  } finally {
    rmSync(top, { recursive: true, force: true })
  }
}

console.log(failures ? `${failures} failure(s)` : 'config ok')
process.exit(failures ? 1 : 0)
