// The project view: modules (JDT LS projects), their source folders and packages, and the libraries
// on the classpath with the versions the build resolved. For "how is this repository laid out" and
// "which version of this library do we actually use".

import { readdirSync } from 'node:fs'
import path from 'node:path'

export type Library = { file: string; name: string; group?: string; version?: string; test: boolean }
/** `uri`: the folder as the tabs spell it (a worktree may map it), for links to its files. */
export type SourceFolder = { path: string; uri: string; display: string; test: boolean; packages: { name: string; files: string[] }[] }
export type ProjectNode = {
  name: string
  root: string
  /** The Java level the project compiles for (e.g. "17"), and the JDK it builds with. */
  javaVersion?: string
  jdk?: string
  /** The JDK's feature version, when it can be read. */
  jdkMajor?: number
  sourceFolders: SourceFolder[]
  libraries: Library[]
}
export type ProjectTree = { projects: ProjectNode[]; truncated: boolean }

/** "1.8" -> 8, "17" -> 17. */
export const javaLevel = (version: string | undefined) => {
  const m = /^(?:1\.)?(\d+)/.exec(version ?? '')
  return m ? Number(m[1]) : undefined
}

/** Maven / Gradle coordinates of a jar from where it sits in the local repository or cache. */
export function libraryOf(file: string, test = false): Library {
  const parts = file.replace(/\\/g, '/').split('/')
  const base = parts[parts.length - 1]
  // ~/.m2/repository/org/projectlombok/lombok/1.18.48/lombok-1.18.48.jar
  const repo = parts.lastIndexOf('repository')
  if (repo >= 0 && parts.length - repo >= 5) {
    const version = parts[parts.length - 2]
    const artifact = parts[parts.length - 3]
    if (base.startsWith(`${artifact}-${version}`)) return { file, name: artifact, group: parts.slice(repo + 1, parts.length - 3).join('.'), version, test }
  }
  // ~/.gradle/caches/modules-2/files-2.1/org.projectlombok/lombok/1.18.48/<sha1>/lombok-1.18.48.jar
  const files = parts.lastIndexOf('files-2.1')
  if (files >= 0 && parts.length - files === 6) return { file, name: parts[files + 2], group: parts[files + 1], version: parts[files + 3], test }
  // Anything else: name-1.2.3.jar
  const m = /^(.+?)-(\d[\w.+-]*)\.jar$/i.exec(base)
  return m ? { file, name: m[1], version: m[2], test } : { file, name: base.replace(/\.jar$/i, ''), test }
}

/** The packages under a source folder and their .java files, packages flattened ("demo.model"). */
export function packagesIn(folder: string, budget: { files: number }): { name: string; files: string[] }[] {
  const packages: { name: string; files: string[] }[] = []
  const walk = (dir: string, name: string, depth: number) => {
    if (depth > 30 || budget.files <= 0) return
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    const files = entries.filter((e) => e.isFile() && /\.java$/i.test(e.name)).map((e) => e.name).sort((a, b) => a.localeCompare(b))
    if (files.length) {
      const kept = files.slice(0, Math.max(0, budget.files))
      budget.files -= files.length
      packages.push({ name: name || '(default package)', files: kept })
    }
    for (const e of entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).sort((a, b) => a.name.localeCompare(b.name))) {
      walk(path.join(dir, e.name), name ? `${name}.${e.name}` : e.name, depth + 1)
    }
  }
  walk(folder, '', 0)
  return packages
}

/** Test sources by their folder name, as Maven and Gradle lay them out. */
export const isTestFolder = (folder: string) => /(^|[\\/])(test|tests|testFixtures|integrationTest|it)([\\/]|$)/i.test(folder)

/** Libraries in both lists are runtime ones; those only on the test classpath are test ones. */
export function librariesOf(runtime: string[], test: string[]): Library[] {
  const jars = (list: string[]) => list.filter((f) => /\.jar$/i.test(f))
  const main = new Set(jars(runtime).map((f) => f.toLowerCase()))
  const all = [...new Map([...jars(runtime), ...jars(test)].map((f) => [f.toLowerCase(), f])).values()]
  return all.map((f) => libraryOf(f, !main.has(f.toLowerCase()))).sort((a, b) => Number(a.test) - Number(b.test) || a.name.localeCompare(b.name))
}

/** Well-known frameworks by an artifact that marks them; the version is that artifact's. */
const FRAMEWORKS: { name: string; group?: string; artifact: RegExp }[] = [
  { name: 'Spring Boot', group: 'org.springframework.boot', artifact: /^spring-boot$/ },
  { name: 'Spring Framework', group: 'org.springframework', artifact: /^spring-core$/ },
  { name: 'Quarkus', group: 'io.quarkus', artifact: /^quarkus-core$/ },
  { name: 'Micronaut', group: 'io.micronaut', artifact: /^micronaut-core$/ },
  { name: 'Jakarta EE', group: 'jakarta.platform', artifact: /^jakarta\.jakartaee-(web-)?api$/ },
  { name: 'Hibernate ORM', group: 'org.hibernate.orm', artifact: /^hibernate-core$/ },
  { name: 'Hibernate ORM', group: 'org.hibernate', artifact: /^hibernate-core$/ },
  { name: 'MyBatis', group: 'org.mybatis', artifact: /^mybatis$/ },
  { name: 'Jackson', group: 'com.fasterxml.jackson.core', artifact: /^jackson-databind$/ },
  { name: 'Lombok', group: 'org.projectlombok', artifact: /^lombok$/ },
  { name: 'MapStruct', group: 'org.mapstruct', artifact: /^mapstruct$/ },
  { name: 'JUnit 5+', group: 'org.junit.jupiter', artifact: /^junit-jupiter-api$/ },
  { name: 'JUnit 4', group: 'junit', artifact: /^junit$/ },
  { name: 'TestNG', group: 'org.testng', artifact: /^testng$/ },
  { name: 'Mockito', group: 'org.mockito', artifact: /^mockito-core$/ },
  { name: 'AssertJ', group: 'org.assertj', artifact: /^assertj-core$/ },
  { name: 'Testcontainers', group: 'org.testcontainers', artifact: /^testcontainers$/ },
  { name: 'SLF4J', group: 'org.slf4j', artifact: /^slf4j-api$/ },
  { name: 'Logback', group: 'ch.qos.logback', artifact: /^logback-classic$/ },
  { name: 'Log4j 2', group: 'org.apache.logging.log4j', artifact: /^log4j-core$/ },
  { name: 'Kotlin', group: 'org.jetbrains.kotlin', artifact: /^kotlin-stdlib$/ },
]

/** "Spring Boot 3.2.1", ... from the libraries on a classpath, each framework once, in the list's order. */
export function frameworksOf(libraries: Library[]): string[] {
  const found = new Map<string, string>()
  for (const f of FRAMEWORKS) {
    if (found.has(f.name)) continue
    // A jar outside a repository has no group: its name alone counts.
    const lib = libraries.find((l) => f.artifact.test(l.name) && (!l.group || !f.group || l.group === f.group))
    if (lib) found.set(f.name, `${f.name}${lib.version ? ` ${lib.version}` : ''}${lib.test ? ' (test)' : ''}`)
  }
  return [...found.values()]
}

/** The terminal command arguments that explain why a library is on the classpath (and which versions lost a conflict). */
export function whyGoals(tool: 'maven' | 'gradle', library: { group?: string; name: string }): string {
  if (tool === 'maven') return `dependency:tree -Dverbose -Dincludes=${library.group ? `${library.group}:` : ''}${library.name}`
  return `dependencyInsight --dependency ${library.group ? `${library.group}:` : ''}${library.name}`
}
