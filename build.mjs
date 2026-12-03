// Builds the plugin into dist/: the editor frame (Monaco + LSP client), Monaco's editor worker,
// and the Node worker that runs JDT LS. `node build.mjs --watch` rebuilds on change.
import * as esbuild from 'esbuild'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const watch = process.argv.includes('--watch')
const monaco = path.resolve('node_modules/monaco-editor/esm/vs')
const monacoLsp = path.resolve('node_modules/monaco-editor/esm/external/monaco-lsp-client/out')

// Overwrite in place: deleting dist/ first makes Orca reload the dev plugin several times.
mkdirSync('dist', { recursive: true })
copyFileSync('static/editor.html', 'dist/editor.html')

// Licenses go in one file instead (dist/THIRD_PARTY_NOTICES.txt, written from the metafiles).
const common = { bundle: true, minify: !watch, sourcemap: watch ? 'inline' : false, logLevel: 'info', legalComments: 'none', metafile: true }

const builds = [
  {
    ...common,
    entryPoints: { editor: 'src/editor/boot.ts' },
    outdir: 'dist',
    format: 'esm',
    target: 'es2022',
    alias: { '@monaco': monaco, '@monaco-lsp': monacoLsp },
    loader: { '.ttf': 'file' },
    assetNames: 'assets/[name]-[hash]',
  },
  {
    ...common,
    entryPoints: { 'editor.worker': path.join(monaco, 'editor/editor.worker.js') },
    outdir: 'dist',
    format: 'iife',
    target: 'es2022',
  },
  {
    // Monaco's own UI strings in Traditional Chinese; loaded before Monaco when Orca's language is Chinese.
    ...common,
    entryPoints: { 'nls.zh-tw': path.join(monaco, 'nls/lang/zh-tw.js') },
    outdir: 'dist',
    format: 'esm',
    target: 'es2022',
  },
  {
    ...common,
    minify: false,
    entryPoints: { worker: 'src/worker/main.ts' },
    outdir: 'dist',
    outExtension: { '.js': '.mjs' },
    format: 'esm',
    platform: 'node',
    target: 'node20',
  },
]

/** The npm packages bundled into dist/, with their licenses (plus Monaco's own third-party list). */
function writeNotices(metafiles) {
  const packages = new Map()
  for (const metafile of metafiles) {
    for (const input of Object.keys(metafile.inputs)) {
      const match = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(input.replace(/\\/g, '/'))
      if (match) packages.set(match[1], path.resolve('node_modules', match[1]))
    }
  }
  const sections = []
  for (const [name, dir] of [...packages].sort()) {
    const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'))
    const licenseFile = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'license'].map((f) => path.join(dir, f)).find((f) => existsSync(f))
    const license = licenseFile ? readFileSync(licenseFile, 'utf8').trim() : ''
    sections.push(`${name} ${pkg.version} (${pkg.license ?? 'see license'})\n${pkg.homepage ?? pkg.repository?.url ?? ''}\n\n${license}`)
    const notices = path.join(dir, 'ThirdPartyNotices.txt')
    if (existsSync(notices)) sections.push(`Third-party notices of ${name}:\n\n${readFileSync(notices, 'utf8').trim()}`)
  }
  const header =
    'Brewhale (Java for Orca) bundles the following software in dist/.\n' +
    'Components downloaded at run time (Eclipse JDT LS, an Eclipse JustJ JRE, Project Lombok, java-debug, vscode-java-test) are listed in NOTICE.md.'
  writeFileSync('dist/THIRD_PARTY_NOTICES.txt', [header, ...sections].join(`\n\n${'='.repeat(78)}\n\n`) + '\n')
}

if (watch) {
  for (const options of builds) await (await esbuild.context(options)).watch()
} else {
  const results = []
  for (const options of builds) results.push(await esbuild.build(options))
  writeNotices(results.map((r) => r.metafile))
}
