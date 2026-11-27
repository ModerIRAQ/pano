/**
 * Rolling file logger, mirroring `Services/LogService.cs`.
 *
 * One file per day in `%APPDATA%/Pano/logs`, kept for 14 days, with a level floor
 * from `PANO_LOG_LEVEL`. Two things the Avalonia build had and this did not:
 * size-based rotation, and a recent-lines buffer — the latter so a diagnostics
 * report can include the tail without re-reading a file that may already have
 * been rotated away.
 *
 * **Every line is redacted on the way out**, not only in the report. A log that
 * can hold an API key on disk is a liability even if nothing ever shares it, and
 * redacting at the single choke point means no call site can forget.
 */
import { appendFileSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { basename, join } from 'node:path'
import { redact } from './redact'

export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error'

const ORDER: Record<LogLevel, number> = { trace: 0, debug: 1, info: 2, warn: 3, error: 4 }
const RETAIN_DAYS = 14

/**
 * Rotate on size as well as on date.
 *
 * A day of `trace` logging in a build that never restarts can be hundreds of
 * megabytes. The Avalonia build capped a file at 5 MB and kept three rolled
 * files; that ceiling is worth having regardless of the retention window, because
 * one day of output can exceed any window you pick.
 */
const MAX_FILE_BYTES = 5 * 1024 * 1024
const MAX_ROLLED_FILES = 3

/** Recent lines held in memory for the diagnostics report. */
const RECENT_CAP = 500

let logDir = ''
let floor: number = ORDER.info
const recent: string[] = []

export function initLogging(dir: string): void {
  logDir = dir
  try {
    mkdirSync(logDir, { recursive: true })
  } catch {
    logDir = ''
  }
  const env = (process.env.PANO_LOG_LEVEL ?? '').toLowerCase()
  if (env in ORDER) floor = ORDER[env as LogLevel]
  prune()
}

/** The most recent lines, oldest first. Feeds `buildDiagnostics`. */
export function recentLines(count = RECENT_CAP): string[] {
  return recent.slice(Math.max(0, recent.length - count))
}

export function loggingDirectory(): string {
  return logDir
}

export function logLevelFloor(): LogLevel {
  return (Object.keys(ORDER) as LogLevel[]).find((k) => ORDER[k] === floor) ?? 'info'
}

/** Drop files older than the retention window, including rolled ones. */
function prune(): void {
  if (!logDir) return
  try {
    const cutoff = Date.now() - RETAIN_DAYS * 86_400_000
    for (const name of readdirSync(logDir)) {
      if (!/^pano-\d{8}(-\d+)?\.log$/.test(name)) continue
      const p = join(logDir, name)
      if (statSync(p).mtimeMs < cutoff) unlinkSync(p)
    }
  } catch {
    /* pruning is best-effort */
  }
}

function fileFor(now: Date): string {
  const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(
    now.getDate()
  ).padStart(2, '0')}`
  return join(logDir, `pano-${stamp}.log`)
}

/**
 * Roll `pano-20261002.log` aside when it would exceed the size cap.
 *
 * Rolls to `pano-20261002-1.log`, shifting older rolls up and dropping the
 * oldest. Renaming rather than truncating, so the tail of the previous file stays
 * readable — a truncated log is useless for the crash it exists to explain.
 */
function rotateIfNeeded(path: string): string {
  try {
    if (statSync(path).size < MAX_FILE_BYTES) return path
  } catch {
    return path
  }
  const m = /^pano-(\d{8})\.log$/.exec(basename(path))
  if (!m) return path
  const stem = join(logDir, `pano-${m[1]}`)
  for (let n = MAX_ROLLED_FILES - 1; n >= 1; n--) {
    try {
      renameSync(`${stem}-${n}.log`, `${stem}-${n + 1}.log`)
    } catch {
      /* that roll does not exist yet */
    }
  }
  try {
    renameSync(path, `${stem}-1.log`)
    return `${stem}-1.log`
  } catch {
    return path
  }
}

function emit(level: LogLevel, message: string, detail?: unknown): void {
  if (ORDER[level] < floor) return
  const now = new Date()
  const ts = `${now.toISOString().slice(0, 23)}Z`
  // Redacted here, at the only place a line is ever written, so no call site can
  // leak a key by forgetting. See `redact.ts` for what this does and does not
  // catch.
  let line = redact(`${ts} [${level.toUpperCase().padEnd(5)}] ${message}`)
  if (detail !== undefined) {
    line +=
      detail instanceof Error
        ? redact(`\n${detail.stack ?? detail.message}`)
        : ` ${redact(stringify(detail))}`
  }
  const sink = level === 'error' || level === 'warn' ? console.error : console.log
  sink(line)

  recent.push(line)
  if (recent.length > RECENT_CAP) recent.splice(0, recent.length - RECENT_CAP)

  if (!logDir) return
  try {
    appendFileSync(rotateIfNeeded(fileFor(now)), `${line}\n`, 'utf8')
  } catch {
    /* never let logging break the app */
  }
}

function stringify(value: unknown): string {
  try {
    return typeof value === 'string' ? value : JSON.stringify(value)
  } catch {
    return String(value)
  }
}

export const Log = {
  trace: (m: string, d?: unknown) => emit('trace', m, d),
  debug: (m: string, d?: unknown) => emit('debug', m, d),
  info: (m: string, d?: unknown) => emit('info', m, d),
  warn: (m: string, d?: unknown) => emit('warn', m, d),
  error: (m: string, d?: unknown) => emit('error', m, d),
  scope(name: string) {
    return {
      trace: (m: string, d?: unknown) => emit('trace', `${name}: ${m}`, d),
      debug: (m: string, d?: unknown) => emit('debug', `${name}: ${m}`, d),
      info: (m: string, d?: unknown) => emit('info', `${name}: ${m}`, d),
      warn: (m: string, d?: unknown) => emit('warn', `${name}: ${m}`, d),
      error: (m: string, d?: unknown) => emit('error', `${name}: ${m}`, d)
    }
  }
}
