/**
 * Diagnostics report.
 *
 * The one thing a user can hand over when something is wrong. The Avalonia build
 * had `DiagnosticsService`; this is its port, with the redaction made stricter —
 * see `util/redact.ts`.
 *
 * The design constraint is that a report is *by definition* going to leave the
 * machine, so it is assembled from a fixed set of sections rather than by dumping
 * arbitrary state. Nothing reaches the file that was not named here: no settings
 * blob, no database rows, no environment, no command lines. That is what makes it
 * safe to attach to a public issue.
 */
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { arch, cpus, release, totalmem, freemem, platform, type as osType } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { redact } from './util/redact'
import { logLevelFloor, loggingDirectory, recentLines } from './util/log'

/** A caller-supplied block, rendered verbatim under `[<name>]`. */
export type DiagnosticsSection = { readonly name: string; readonly body: string }

function appVersion(): string {
  // `getVersion()` is the packaged version; in a dev run it is the placeholder
  // from package.json, which is still the most useful thing to report.
  try {
    return app.getVersion()
  } catch {
    return 'unknown'
  }
}

function section(name: string, lines: string[]): string {
  return [`[${name}]`, ...lines, ''].join('\n')
}

/**
 * Assemble the report.
 *
 * `extra` is for live state the caller already has — pane counts, plugin count —
 * so this module does not need to know about any of it.
 */
export function buildDiagnostics(extra: DiagnosticsSection[] = []): string {
  const now = new Date()
  const parts: string[] = [
    section('Application', [
      `Name            Pano`,
      `Version         ${appVersion()}`,
      `Electron        ${safe(() => process.versions.electron)}`,
      `Chromium        ${safe(() => process.versions.chrome)}`,
      `Node            ${process.version}`,
      `Packaged        ${safe(() => String(app.isPackaged))}`,
      `Report taken    ${now.toISOString()}`
    ]),
    section('Environment', [
      `OS              ${safe(() => `${osType()} ${release()} (${platform()})`)}`,
      `Architecture    ${arch()}`,
      `Processors      ${safe(() => String(cpus().length))}`,
      `Memory          ${safe(() => `${(totalmem() / 1024 ** 3).toFixed(1)} GB total, ${(freemem() / 1024 ** 3).toFixed(1)} GB free`)}`,
      `Locale          ${safe(() => process.env.LANG ?? '(unset)')}`,
      // The single most useful fact for a bug that only reproduces for one user.
      `Display scale   ${safe(() => String(process.env.PANO_DISPLAY_SCALE ?? 'system default'))}`
    ]),
    section('Logging', [
      `Directory       ${loggingDirectory() || '(unavailable)'}`,
      `Level floor     ${logLevelFloor()}`,
      `PANO_LOG_LEVEL  ${process.env.PANO_LOG_LEVEL || '(unset)'}`,
      `Files present   ${safe(() => describeLogs())}`
    ])
  ]

  for (const extraSection of extra) {
    parts.push(section(extraSection.name, extraSection.body.split('\n')))
  }

  const tail = recentLines()
  parts.push(
    section(
      'Recent log',
      tail.length
        ? tail
        : ['(the in-memory log buffer is empty; see the log directory above)']
    )
  )

  parts.push(
    section(
      'Notes',
      [
        'This report is redacted: API keys, tokens, JWTs and URL credentials are',
        'replaced with [redacted] before the report is written. It still contains',
        'recent terminal and page output, so read it before sharing.'
      ]
    )
  )

  // Belt and braces. Everything above is assembled from a fixed set of values,
  // but `extra` is caller-supplied and the tail is log text, so the whole thing
  // goes through the redactor once more before it can reach the disk.
  return redact(parts.join('\n'))
}

function safe(fn: () => string): string {
  try {
    return fn()
  } catch {
    return '(unavailable)'
  }
}

function describeLogs(): string {
  const dir = loggingDirectory()
  if (!dir || !existsSync(dir)) return '(none)'
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith('.log'))
      .map((f) => {
        const size = statSync(join(dir, f)).size
        return `${f} (${(size / 1024).toFixed(1)} KB)`
      })
      .join(', ')
  } catch {
    return '(unavailable)'
  }
}

/**
 * Write the report and return its path.
 *
 * Under `userData/diagnostics`, not the log directory: a report is a deliberate
 * artefact the user asked for, and mixing it in with rolling logs would let the
 * pruner delete it.
 */
export function exportDiagnostics(extra: DiagnosticsSection[] = []): string {
  const dir = join(app.getPath('userData'), 'diagnostics')
  mkdirSync(dir, { recursive: true })
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace('T', '-')
    .slice(0, 15)
  const path = join(dir, `diagnostics-${stamp}.txt`)
  writeFileSync(path, buildDiagnostics(extra), 'utf8')
  return path
}
