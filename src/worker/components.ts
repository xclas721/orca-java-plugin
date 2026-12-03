// The exact builds the plugin downloads when no path is set: one JDT LS, one JRE and one Lombok per
// release. Bump them together, then run the upgrade check
// (test/upgrade.mjs) against the new JDT LS before releasing. Every download is checked against the
// SHA-256 here, so a URL that starts serving something else fails instead of running it.

import type { Message } from '../i18n'

export type Download = {
  url: string
  sha256: string
  size: number
  format: 'tar.gz' | 'zip' | 'jar'
}

export type Component = {
  /** Folder name under the managed root. */
  id: string
  /** What the status bar says while downloading; translated when shown (`.en` in log lines). */
  title: Message
  version: string
  download: Download
}

/** JDT LS needs Java 21 or newer to run (its MANIFEST's Bundle-RequiredExecutionEnvironment). */
export const SERVER_JAVA_MIN = 21

export const JDTLS: Component = {
  id: 'jdtls-1.63.0',
  title: { en: 'JDT LS 1.63.0', zh: 'JDT LS 1.63.0' },
  version: '1.63.0',
  download: {
    url: 'https://download.eclipse.org/jdtls/milestones/1.63.0/jdt-language-server-1.63.0-202610191322.tar.gz',
    sha256: 'b1f2abe0b3cccb462cf64fb4a5587c7d09df60cf8be7748b152cbd89d018bdc4',
    size: 51143565,
    format: 'tar.gz',
  },
}

export const LOMBOK: Component = {
  id: 'lombok-1.18.48',
  title: { en: 'Lombok 1.18.48', zh: 'Lombok 1.18.48' },
  version: '1.18.48',
  download: {
    url: 'https://repo.maven.apache.org/maven2/org/projectlombok/lombok/1.18.48/lombok-1.18.48.jar',
    sha256: '85477a4655ebb2c074a9099cfb749be454449fee564d4282610df1b85f7c508b',
    size: 2055065,
    format: 'jar',
  },
}

// JDT LS extension bundles for running, debugging and testing. Microsoft publishes them only inside
// its VS Code extensions (MIT; the jars inside are EPL), so the .vsix (a zip) is downloaded and its
// server/ folder kept.

/** java-debug: launches programs and speaks the Debug Adapter Protocol. */
export const JAVA_DEBUG: Component = {
  id: 'java-debug-0.53.2',
  title: { en: 'Java debugger 0.53.2', zh: 'Java 偵錯工具 0.53.2' },
  version: '0.53.2',
  download: {
    url: 'https://open-vsx.org/api/vscjava/vscode-java-debug/0.60.0/file/vscjava.vscode-java-debug-0.60.0.vsix',
    sha256: 'f09ebe358a7b08b3c17b21b8d8207b0649acad120eb6f1604dc4f15379f59d66',
    size: 3461057,
    format: 'zip',
  },
}

/** vscode-java-test's server side: finds tests and builds the JUnit / TestNG launch. */
export const JAVA_TEST: Component = {
  id: 'java-test-0.43.1',
  title: { en: 'Java test runner 0.43.1', zh: 'Java 測試執行器 0.43.1' },
  version: '0.43.1',
  download: {
    url: 'https://open-vsx.org/api/vscjava/vscode-java-test/0.47.0/file/vscjava.vscode-java-test-0.47.0.vsix',
    sha256: '0fba1ecd2913f40185a8a91c0e5f342418b67dbe0516d813e0ae6b514c1fff99',
    size: 4914426,
    format: 'zip',
  },
}

/** Jars in a java-test install that are not OSGi bundles for JDT LS (they go on a test's classpath). */
export const NOT_BUNDLES = /^(com\.microsoft\.java\.test\.runner-jar-with-dependencies|jacocoagent)\.jar$/

// The Java that runs JDT LS: Eclipse JustJ's "full" JRE. Unlike a plain
// JRE download it has every JDK module, including jdk.jdi, which the debugger (java-debug, running
// inside JDT LS) needs. "stripped" drops debug symbols only.
const JUSTJ = 'https://download.eclipse.org/justj/jres/25/downloads/20261124_0953/org.eclipse.justj.openjdk.hotspot.jre.full.stripped-25.0.5.1-'
const JRE_VERSION = '25.0.5.1'

const JRE_BUILDS: Record<string, Omit<Download, 'url' | 'format'> & { file: string }> = {
  'win32-x64': { file: 'win32-x86_64', sha256: '60a72de0ab25ba22469cc77d5bf7534cc781b6771e6be091b9c991a1be2ee6f9', size: 79855110 },
  'win32-arm64': { file: 'win32-aarch64', sha256: '8b862cb0dddea396e83a1e0c7970dbe2613d6863a6316cce1fbb1f3c3ab5c140', size: 77285095 },
  'darwin-x64': { file: 'macosx-x86_64', sha256: '9aa5bb5fdf84a74169466c2c4a0e0cd63b3bae2456970b441e74487451b517fe', size: 79786984 },
  'darwin-arm64': { file: 'macosx-aarch64', sha256: '577c70a2c77f6bedc672e686b0a9057687b44a129734bbc06507af98844c0f97', size: 78402787 },
  'linux-x64': { file: 'linux-x86_64', sha256: '623673a1c88f2c514b07ba3cc90f8bfc08be00000be5528159c31c55aace3dab', size: 83492469 },
  'linux-arm64': { file: 'linux-aarch64', sha256: '91eeb04d02793def02e24cc51a92697afb55672004ed1104b41dd7b50e33e269', size: 82658157 },
}

/** glibc Linux only: these builds do not run on musl (Alpine). */
function isMusl(): boolean {
  if (process.platform !== 'linux') return false
  const header = (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header
  return !header?.glibcVersionRuntime
}

/**
 * The runtime build for this machine, or null when there is none (then a JDK 21+ on the machine, or
 * the serverJavaHome setting, runs JDT LS).
 */
export function jreComponent(platform = process.platform, arch = process.arch): Component | null {
  const key = `${platform}-${arch}`
  const build = JRE_BUILDS[key]
  if (!build || (platform === 'linux' && isMusl())) return null
  return {
    id: `justj-${JRE_VERSION}-${key}`,
    title: { en: `Java runtime ${JRE_VERSION}`, zh: `Java 執行環境 ${JRE_VERSION}` },
    version: JRE_VERSION,
    download: { url: `${JUSTJ}${build.file}.tar.gz`, sha256: build.sha256, size: build.size, format: 'tar.gz' },
  }
}
