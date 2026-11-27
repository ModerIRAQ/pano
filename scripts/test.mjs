/**
 * Test runner.
 *
 * The native modules (`node-pty`, `better-sqlite3`) are built against
 * *Electron's* ABI, not Node's, because that is where they run in production.
 * Plain `node vitest` cannot load them — the ABI versions differ.
 *
 * Electron can act as its own Node with `ELECTRON_RUN_AS_NODE=1`, in which case
 * `process.versions.modules` matches the build the natives were compiled for. So
 * the suite runs under Electron, which means the store and terminal tests
 * exercise the exact binaries the app ships rather than a parallel build that
 * could drift.
 */
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { join, dirname } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const require = createRequire(import.meta.url)

const args = process.argv.slice(2)
const vitestArgs = args.length ? args : ['run']

let electronPath
try {
  // `electron` exports the absolute path to its binary.
  electronPath = require('electron')
} catch {
  console.error('[test] Could not resolve the Electron binary. Run `npm run setup` first.')
  process.exit(1)
}

const vitestEntry = require.resolve('vitest/vitest.mjs')

const child = spawn(electronPath, [vitestEntry, ...vitestArgs], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
})

child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal)
  else process.exit(code ?? 0)
})