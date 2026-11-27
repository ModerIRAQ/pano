/**
 * Loader for the native `win_sys` Node-API (N-API v8) helper addon.
 *
 * Replaces spawning hidden Windows LOLBins (`powershell.exe`, `reg.exe`,
 * `taskkill.exe`) with direct Read-Only / Terminate Win32 API calls so Pano
 * avoids EDR/AV behavioral heuristics.
 */
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Log } from './util/log'

export interface WinProcessEntry {
  pid: number
  parent: number
  name: string
}

export interface WinSysAddon {
  listProcesses(): WinProcessEntry[]
  getProcessCommandLine(pid: number): string
  readRegistryString(scope: 'HKLM' | 'HKCU', subKey: string, valueName: string): string
  killProcessTree(pids: number[]): number
}

let loaded = false
let cached: WinSysAddon | null = null

export function getWinSys(): WinSysAddon | null {
  if (process.platform !== 'win32') return null
  if (loaded) return cached
  loaded = true

  const dir = typeof __dirname === 'string' ? __dirname : dirname(fileURLToPath(import.meta.url))
  const req = createRequire(join(dir, 'winSys.js'))

  const candidates = [
    join(dir.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1'), '..', 'native', 'win_sys.node'),
    join(dir, '..', 'native', 'win_sys.node'),
    join(dir, '..', '..', 'native', 'win-sys', 'build', 'Release', 'win_sys.node'),
    join(process.cwd(), 'native', 'win-sys', 'build', 'Release', 'win_sys.node')
  ]

  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue
    try {
      cached = req(candidate) as WinSysAddon
      return cached
    } catch (err) {
      Log.warn(`winSys: failed to load native addon from ${candidate}`, err)
    }
  }

  Log.warn('winSys: native win_sys.node addon not found; Windows native helpers disabled')
  return null
}
