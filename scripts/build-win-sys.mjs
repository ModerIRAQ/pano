import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..')

if (process.platform !== 'win32') {
  console.log('[win-sys] non-Windows platform, skipping')
  process.exit(0)
}

const nodeGypBin = join(root, 'node_modules', 'node-gyp', 'bin', 'node-gyp.js')
if (!existsSync(nodeGypBin)) {
  console.error(`[win-sys] node-gyp not found at ${nodeGypBin}`)
  process.exit(1)
}

const addonDir = join(root, 'native', 'win-sys')
console.log('[win-sys] building native N-API addon...')
const res = spawnSync(process.execPath, [nodeGypBin, 'rebuild'], {
  cwd: addonDir,
  stdio: 'inherit'
})

if (res.error) {
  console.error('[win-sys] failed to launch node-gyp:', res.error)
  process.exit(1)
}

process.exit(res.status ?? 1)
