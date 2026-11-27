/**
 * OS-protected secrets.
 *
 * The Avalonia build shelled out to PowerShell to reach `ProtectedData`
 * (`Services/SecureStorage.cs`). Electron ships the same primitive natively as
 * `safeStorage`, which on Windows is DPAPI `CurrentUser` — the identical security
 * boundary, without a ~200 ms PowerShell process per call or a dependency on the
 * user's execution policy.
 *
 * There is deliberately no portable fallback, and that decision is inherited
 * from the original: an AES key derived from `SHA256("{user}@{machine}:{dir}")`
 * is recomputable by any local process in three lines, which is obfuscation
 * rather than security. When `safeStorage` reports it is unavailable (Linux
 * without a keyring, macOS before first unlock) every entry point degrades to
 * "no secret" and the caller keeps the value in memory for the session only.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { safeStorage } from 'electron'
import { Log } from './log'

let storageDirectory = ''

export function initSecureStorage(appDataDir: string): void {
  storageDirectory = appDataDir
  try {
    mkdirSync(storageDirectory, { recursive: true })
  } catch {
    /* callers surface their own failures */
  }
}

/**
 * Whether a secret can actually be protected right now.
 *
 * `safeStorage` is probed on every platform rather than assumed on Windows: it
 * wraps DPAPI `CurrentUser` there, and probing it means a host where the module
 * is absent — before `app.ready`, or under `ELECTRON_RUN_AS_NODE` — degrades to
 * "no secret" instead of throwing from inside a constructor. The reason is logged
 * once rather than on every call.
 */
let warnedUnavailable = false

function canProtect(): boolean {
  try {
    if (safeStorage && safeStorage.isEncryptionAvailable()) return true
  } catch {
    /* fall through to the single warning below */
  }
  if (!warnedUnavailable) {
    warnedUnavailable = true
    Log.warn(
      'SecureStorage: the OS keystore is unavailable; secrets will be kept in memory for this session only'
    )
  }
  return false
}

/** UTF-8 string -> base64 ciphertext. `null` for empty input or failure. */
export function protect(plainText: string | null | undefined): string | null {
  if (!plainText) return null
  if (!canProtect()) return null
  try {
    return safeStorage.encryptString(plainText).toString('base64')
  } catch (err) {
    Log.error('SecureStorage.Protect failed; secret was not persisted.', err)
    return null
  }
}

/** base64 ciphertext -> UTF-8 string. `null` for empty/corrupt/other-user. */
export function unprotect(encryptedBase64: string | null | undefined): string | null {
  if (!encryptedBase64) return null
  if (!canProtect()) return null
  try {
    return safeStorage.decryptString(Buffer.from(encryptedBase64, 'base64'))
  } catch (err) {
    // A blob protected by a different user, or by a previous profile, lands
    // here. Treat it as "no secret" rather than crashing the settings screen.
    Log.warn('SecureStorage.Unprotect failed; returning no secret.', err)
    return null
  }
}

function resolveSafePath(fileName: string): string | null {
  const bad = new Set<string>([sep, '\\', '/', ':', '*', '?', '"', '<', '>', '|'])
  if (!fileName || fileName === '.' || fileName === '..') return null
  for (const ch of fileName) if (bad.has(ch)) return null
  return join(storageDirectory, fileName)
}

export function saveProtected(fileName: string, content: string): boolean {
  const protectedText = protect(content)
  if (protectedText === null) return false
  const path = resolveSafePath(fileName)
  if (!path) return false
  try {
    mkdirSync(storageDirectory, { recursive: true })
    writeFileSync(path, protectedText, 'utf8')
    return true
  } catch (err) {
    Log.error('SecureStorage.SaveProtected failed.', err)
    return false
  }
}

export function loadProtected(fileName: string): string | null {
  const path = resolveSafePath(fileName)
  if (!path || !existsSync(path)) return null
  try {
    return unprotect(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}
