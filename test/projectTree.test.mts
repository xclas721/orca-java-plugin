// Offline checks of the project view's helpers.
// Run: npm test
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { frameworksOf, isTestFolder, librariesOf, libraryOf, packagesIn, whyGoals } from '../src/worker/projectTree'

let failures = 0
const eq = (actual: unknown, expected: unknown, what: string) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) {
    failures++
    console.log(`  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`)
  }
}
const pick = (l: ReturnType<typeof libraryOf>) => [l.group ?? null, l.name, l.version ?? null, l.test]

// ---- coordinates from where the jar is ------------------------------------------------------------
eq(pick(libraryOf('C:\\Users\\me\\.m2\\repository\\org\\projectlombok\\lombok\\1.18.48\\lombok-1.18.48.jar')), ['org.projectlombok', 'lombok', '1.18.48', false], 'Maven repository')
eq(pick(libraryOf('/home/me/.m2/repository/org/junit/jupiter/junit-jupiter-api/5.10.1/junit-jupiter-api-5.10.1.jar', true)), ['org.junit.jupiter', 'junit-jupiter-api', '5.10.1', true], 'Maven repository, test scope')
eq(pick(libraryOf('/home/me/.gradle/caches/modules-2/files-2.1/com.google.guava/guava/33.0.0-jre/abc123/guava-33.0.0-jre.jar')), ['com.google.guava', 'guava', '33.0.0-jre', false], 'Gradle cache')
eq(pick(libraryOf('/p/lib/commons-io-2.15.1.jar')), [null, 'commons-io', '2.15.1', false], 'a jar elsewhere, version from its name')
eq(pick(libraryOf('/p/lib/tools.jar')), [null, 'tools', null, false], 'a jar without a version')

// ---- runtime vs test --------------------------------------------------------------------------------
eq(
  librariesOf(['/r/a/x/1/x-1.jar', '/p/target/classes'], ['/r/a/x/1/x-1.jar', '/r/b/junit/5/junit-5.jar', '/p/target/test-classes']).map((l) => [l.name, l.test]),
  [['x', false], ['junit', true]],
  'jars only (no class folders), runtime first, test-only ones marked',
)

// ---- source folders -------------------------------------------------------------------------------
eq([isTestFolder('src/test/java'), isTestFolder('src/main/java'), isTestFolder('src/integrationTest/java'), isTestFolder('src/contest')], [true, false, true, false], 'test source folders')
{
  const dir = mkdtempSync(path.join(os.tmpdir(), 'orca-java-tree-'))
  try {
    mkdirSync(path.join(dir, 'demo', 'model'), { recursive: true })
    mkdirSync(path.join(dir, 'demo', '.hidden'), { recursive: true })
    writeFileSync(path.join(dir, 'Top.java'), '')
    writeFileSync(path.join(dir, 'demo', 'B.java'), '')
    writeFileSync(path.join(dir, 'demo', 'A.java'), '')
    writeFileSync(path.join(dir, 'demo', 'notes.txt'), '')
    writeFileSync(path.join(dir, 'demo', 'model', 'P.java'), '')
    writeFileSync(path.join(dir, 'demo', '.hidden', 'H.java'), '')
    eq(packagesIn(dir, { files: 100 }), [{ name: '(default package)', files: ['Top.java'] }, { name: 'demo', files: ['A.java', 'B.java'] }, { name: 'demo.model', files: ['P.java'] }], 'packages, flattened and sorted; hidden folders and other files skipped')
    const budget = { files: 2 }
    eq(packagesIn(dir, budget).flatMap((p) => p.files).length, 2, 'stops at the file budget')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// ---- why is it here --------------------------------------------------------------------------------
eq(whyGoals('maven', { group: 'org.projectlombok', name: 'lombok' }), 'dependency:tree -Dverbose -Dincludes=org.projectlombok:lombok', 'Maven, with the versions that lost a conflict')
eq(whyGoals('gradle', { group: 'com.google.guava', name: 'guava' }), 'dependencyInsight --dependency com.google.guava:guava', 'Gradle')

// ---- frameworks ---------------------------------------------------------------------------------
eq(
  frameworksOf(librariesOf(
    ['/r/org/springframework/boot/spring-boot/3.2.1/spring-boot-3.2.1.jar', '/r/org/springframework/spring-core/6.1.2/spring-core-6.1.2.jar', '/r/org/projectlombok/lombok/1.18.30/lombok-1.18.30.jar'],
    ['/r/org/junit/jupiter/junit-jupiter-api/5.10.1/junit-jupiter-api-5.10.1.jar', '/r/org/springframework/boot/spring-boot/3.2.1/spring-boot-3.2.1.jar'],
  ).map((l) => ({ ...l, file: l.file.replace('/r/', '/home/me/.m2/repository/') }))),
  ['Spring Boot 3.2.1', 'Spring Framework 6.1.2', 'Lombok 1.18.30', 'JUnit 5+ 5.10.1 (test)'],
  'frameworks with versions, test-only ones marked',
)
eq(frameworksOf([libraryOf('/home/me/.m2/repository/com/example/spring-boot/1.0/spring-boot-1.0.jar')]), [], 'a same-named artifact from another group is not Spring Boot')
eq(frameworksOf([]), [], 'nothing known')

console.log(failures ? `${failures} failure(s)` : 'project tree ok')
process.exit(failures ? 1 : 0)
