/**
 * WSL browsing helpers: distro listing and remote directory reads via
 * `wsl.exe` one-shots. Windows-only by construction — every entry point
 * degrades to empty/error on other platforms.
 */
import { execFile } from 'node:child_process'
import type { RemoteListing } from '../../shared/types'
import { shQuote } from './posix'
import { resolveWslExe } from './sshArgs'

const TIMEOUT_MS = 10_000

function run(args: string[]): Promise<{ code: number; out: Buffer }> {
  return new Promise((resolve, reject) => {
    const wsl = resolveWslExe()
    if (!wsl) return reject(new Error('wsl.exe is not installed.'))
    execFile(
      wsl,
      args,
      { timeout: TIMEOUT_MS, windowsHide: true, encoding: 'buffer' },
      (err, stdout) => {
        const out = Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout ?? ''), 'utf8')
        if (err && out.length === 0) return reject(err)
        const rawCode = (err as { code?: unknown } | null)?.code
        resolve({ code: typeof rawCode === 'number' ? rawCode : 0, out })
      }
    )
  })
}

/** `wsl -l -q` prints UTF-16LE; decode, strip NULs/BOM and blank lines. */
export async function listWslDistros(): Promise<string[]> {
  if (process.platform !== 'win32') return []
  try {
    const { out } = await run(['-l', '-q'])
    const text = out.toString('utf16le').replace(/\uFEFF|\0/g, '')
    return text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
  } catch {
    return []
  }
}

const homeCache = new Map<string, string>()

/** `$HOME` inside the distro, cached — it cannot change underneath a session. */
async function wslHome(distro: string): Promise<string> {
  const cached = homeCache.get(distro)
  if (cached !== undefined) return cached
  const { out } = await run(['-d', distro, '--', 'sh', '-c', 'echo "$HOME"'])
  const home = out.toString('utf8').trim()
  homeCache.set(distro, home)
  return home
}

/** `~`/`~/x` resolve against the distro's `$HOME`; absolute paths pass through. */
async function resolveWslPath(distro: string, path: string): Promise<string> {
  const p = (path ?? '').trim() || '~'
  if (p === '~') return wslHome(distro)
  if (p.startsWith('~/')) return `${await wslHome(distro)}/${p.slice(2)}`
  return p
}

/**
 * `cd` into the directory, print its resolved path, then `ls -1Ap` so
 * directories carry a trailing `/` and `.`/`..` never appear.
 */
export async function wslListDir(distro: string, path: string): Promise<RemoteListing> {
  if (process.platform !== 'win32') {
    return { ok: false, path, entries: [], error: 'WSL is only available on Windows.' }
  }
  try {
    const target = await resolveWslPath(distro, path)
    /*
     * The path is interpolated, not passed positionally: wsl.exe wraps the
     * command in the default shell and drops `sh -c` positional args, so
     * `sh -c 'cd -- "$1"' _ <path>` lists the *Windows* cwd, not <path>.
     */
    const { code, out } = await run([
      '-d',
      distro,
      '--',
      'sh',
      '-c',
      `cd -- ${shQuote(target)} && pwd && ls -1Ap`
    ])
    const lines = out
      .toString('utf8')
      .split('\n')
      .map((l) => l.replace(/\r$/, ''))
    const resolved = lines.shift()?.trim() ?? target
    if (code !== 0 || !resolved) {
      return { ok: false, path, entries: [], error: `Could not list '${target}'.` }
    }
    const entries = lines
      .filter((l) => l && l !== './' && l !== '../')
      .map((l) => ({ name: l.endsWith('/') ? l.slice(0, -1) : l, isDir: l.endsWith('/') }))
      .sort((a, b) =>
        a.isDir === b.isDir
          ? a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
          : a.isDir
            ? -1
            : 1
      )
    return { ok: true, path: resolved, entries }
  } catch (err) {
    return { ok: false, path, entries: [], error: (err as Error).message }
  }
}

export async function wslMkdir(
  distro: string,
  path: string
): Promise<{ ok: boolean; result: string }> {
  if (process.platform !== 'win32') {
    return { ok: false, result: 'WSL is only available on Windows.' }
  }
  try {
    const target = await resolveWslPath(distro, path)
    // Same interpolation rule as wslListDir — positional args do not survive.
    const { code, out } = await run([
      '-d',
      distro,
      '--',
      'sh',
      '-c',
      `mkdir -p -- ${shQuote(target)}`
    ])
    if (code !== 0) {
      return { ok: false, result: out.toString('utf8').trim() || `Could not create '${target}'.` }
    }
    return { ok: true, result: `Created ${target}` }
  } catch (err) {
    return { ok: false, result: (err as Error).message }
  }
}
