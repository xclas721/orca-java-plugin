// Builds the plugin into dist/: the editor frame (Monaco + LSP client), Monaco's editor worker,
// and the Node worker that runs JDT LS. `node build.mjs --watch` rebuilds on change.
import * as esbuild from 'esbuild'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import wawoff2 from 'wawoff2'

const watch = process.argv.includes('--watch')

/**
 * Monaco's icon font ships as TTF; the plugin catalog accepts web fonts (WOFF/WOFF2) only,
 * so codicon.css is rewritten to load a WOFF2 made from that TTF at build time.
 */
const woff2Codicons = {
  name: 'codicon-woff2',
  setup(build) {
    build.onLoad({ filter: /[\\/]codicon[\\/]codicon\.css$/ }, (args) => {
      const css = readFileSync(args.path, 'utf8')
      const rewritten = css.replace('url(./codicon.ttf) format("truetype")', 'url(./codicon.woff2) format("woff2")')
      if (rewritten === css) throw new Error('codicon.css no longer loads ./codicon.ttf: update woff2Codicons in build.mjs')
      return { contents: rewritten, loader: 'css', resolveDir: path.dirname(args.path) }
    })
    build.onResolve({ filter: /^\.\/codicon\.woff2$/ }, (args) => ({ path: path.join(args.resolveDir, 'codicon.woff2'), namespace: 'codicon-woff2' }))
    build.onLoad({ filter: /.*/, namespace: 'codicon-woff2' }, async (args) => ({
      contents: await wawoff2.compress(readFileSync(args.path.replace(/\.woff2$/, '.ttf'))),
      loader: 'file',
    }))
  },
}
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
    plugins: [woff2Codicons],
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
