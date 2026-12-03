// Offline checks of reading the CI configuration (src/worker/ciConfig.ts).
// Run: npm test
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildCommandsIn, majorOf, parseGithubWorkflow, parseGitlabCi, readCiConfigs } from '../src/worker/ciConfig'
import { buildCommand, gradleModules, mavenModules } from '../src/worker/buildTool'

let failures = 0
const eq = (actual: unknown, expected: unknown, what: string) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) {
    failures++
    console.log(`  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`)
  }
}

eq(buildCommandsIn('./mvnw -B verify && echo done'), [{ tool: 'maven', goals: '-B verify' }], 'a wrapper command, the rest of the line left out')
eq(buildCommandsIn('cd app; gradle test --info'), [{ tool: 'gradle', goals: 'test --info' }], 'after a cd')
eq(buildCommandsIn('mvn -B package \\\n  -DskipTests'), [{ tool: 'maven', goals: '-B package -DskipTests' }], 'a continued line')
eq(buildCommandsIn('mvn -Drevision=${{ github.sha }} deploy'), [], 'a command with CI expressions: not runnable here')
eq(buildCommandsIn('xvfb-run -a ./gradlew check'), [{ tool: 'gradle', goals: 'check' }], 'behind xvfb-run')
eq(buildCommandsIn('npm test'), [], 'other tools: none')
eq(buildCommandsIn('mvn test\u000frm -rf x'), [], 'a control character: refused')
eq(buildCommandsIn("mvn -pl '!docs' verify"), [], 'quotes and history expansion: refused')
eq(buildCommandsIn('gradle test --tests *Foo'), [], 'globs: refused')

const workflow = `name: CI
on: [push]
jobs:
  build:
    runs-on: ubuntu-latest
    strategy:
      matrix:
        java: [ '17', 21 ]
        os:
          - ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-java@v4
        with:
          distribution: temurin
          java-version: \${{ matrix.java }}
      - name: Build
        run: ./mvnw -B verify
      - run: |
          echo start
          mvn -B -Pci test
  lint:
    steps:
      - uses: actions/setup-java@v4
        with:
          java-version-file: .java-version
      - run: gradle spotlessCheck # format
`
eq(parseGithubWorkflow(workflow, (f) => (f === '.java-version' ? '11\n' : null)), {
  java: ['17', '21', '11'],
  commands: [
    { tool: 'maven', goals: '-B verify' },
    { tool: 'maven', goals: '-B -Pci test' },
    { tool: 'gradle', goals: 'spotlessCheck' },
  ],
}, 'GitHub: a matrix of JDKs, a version file, one-line and block run: commands')

eq(parseGitlabCi(`image: maven:3.9.6-eclipse-temurin-17
test:
  image: gradle:8.5-jdk21
  script:
    - gradle test
    - echo ok
build:
  script:
    - mvn -B package
`), { java: ['17', '21'], commands: [{ tool: 'gradle', goals: 'test' }, { tool: 'maven', goals: '-B package' }] }, 'GitLab: JDKs from the image tags, Maven and Gradle script lines')

eq([majorOf('1.8'), majorOf('17'), majorOf('21.0.2'), majorOf('17-ea'), majorOf('latest')], [8, 17, 21, 17, null], 'major versions')

const repo = mkdtempSync(path.join(os.tmpdir(), 'orca-java-ci-'))
try {
  mkdirSync(path.join(repo, '.git'))
  mkdirSync(path.join(repo, '.github', 'workflows'), { recursive: true })
  mkdirSync(path.join(repo, 'service'))
  writeFileSync(path.join(repo, '.github', 'workflows', 'ci.yml'), 'jobs:\n  b:\n    steps:\n      - uses: actions/setup-java@v4\n        with:\n          java-version: 17\n      - run: mvn -B verify\n')
  writeFileSync(path.join(repo, '.github', 'workflows', 'docs.yml'), 'jobs:\n  d:\n    steps:\n      - run: npm run docs\n')
  eq(readCiConfigs(path.join(repo, 'service')), [{ file: '.github/workflows/ci.yml', java: ['17'], commands: [{ tool: 'maven', goals: '-B verify' }] }], 'found from a project below the repository root; workflows without Java left out')
} finally {
  rmSync(repo, { recursive: true, force: true })
}

// Module names and folder names come from the repository and end up in a terminal command line.
const build = mkdtempSync(path.join(os.tmpdir(), 'orca-java-build-'))
try {
  writeFileSync(path.join(build, 'pom.xml'), '<project><modules><module>api</module><module>api;Start-Process calc</module><module>web\n$(id)</module><module>../shared</module></modules></project>')
  eq(mavenModules(build), ['api', '../shared'], 'Maven modules: names a shell would read are left out')
  writeFileSync(path.join(build, 'settings.gradle'), "include ':app', 'lib`whoami`', 'x;y'\n")
  eq(gradleModules(build), [':app'], 'Gradle projects: names a shell would read are left out')
  const info = (dir: string) => ({ tool: 'maven' as const, wrapper: false, dir: path.join(build, dir), goals: [], modules: [] })
  eq(buildCommand(info('my app'), 'verify', build), `mvn -f "${path.join('my app', 'pom.xml')}" verify`, 'a folder with a space: quoted')
  let refused = false
  try {
    buildCommand(info('a$(id)'), 'verify', build)
  } catch {
    refused = true
  }
  eq(refused, true, 'a folder with $( ): refused rather than expanded inside double quotes')
} finally {
  rmSync(build, { recursive: true, force: true })
}

console.log(failures ? `${failures} failure(s)` : 'ci config ok')
process.exit(failures ? 1 : 0)
