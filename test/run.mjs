// Bundles a TypeScript test (which imports src/ modules without extensions) and runs it with Node.
// usage: node test/run.mjs test/<name>.test.mts [args...]
import * as esbuild from 'esbuild'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const [entry, ...args] = process.argv.slice(2)
if (!entry) {
  console.error('usage: node test/run.mjs <test file> [args...]')
  process.exit(2)
}
const out = mkdtempSync(path.join(os.tmpdir(), 'orca-java-test-'))
const outfile = path.join(out, `${path.basename(entry).replace(/\.\w+$/, '')}.mjs`)
await esbuild.build({ entryPoints: [entry], outfile, bundle: true, platform: 'node', format: 'esm', target: 'node20', logLevel: 'warning' })
const result = spawnSync(process.execPath, [outfile, ...args], { stdio: 'inherit' })
rmSync(out, { recursive: true, force: true })
process.exit(result.status ?? 1)
