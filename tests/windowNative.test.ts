/**
 * Native window behaviour.
 *
 * The bug this file exists to prevent: the main window was created with
 * `transparent: true`. On Windows that drops `WS_THICKFRAME` from the window
 * (which is also why Electron's docs warn that transparent windows are "not
 * resizable"), and Aero Snap only engages for a resizable frame — dragging Pano
 * to the top of the screen did nothing, no snap preview appeared, double-click
 * could not maximize, and the native maximize animation was gone.
 *
 * The immersive look must come from the shell base in CSS and, on Windows 11,
 * the system material — never from window-level transparency: the window has to
 * stay snap-eligible.
 *
 * These assertions are on source text, like `browserContainment.test.ts`,
 * because the real behaviour needs a live OS-level drag; the scripted drag that
 * exercises it end to end is recorded in STATUS.md.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (relative: string): string => readFileSync(join(__dirname, '..', relative), 'utf8')

/** Strip comments — the file explains the transparent-window trap in prose. */
const code = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

const windowSource = code(read('src/main/window.ts'))
const start = windowSource.indexOf('export function createMainWindow')
const end = windowSource.indexOf('export function applyBackdrop')
/** The main window's constructor options only — the Settings dialog is separate. */
const mainWindowOptions = windowSource.slice(start, end)

describe('the main window stays snap-eligible', () => {
  it('has a main window to inspect at all', () => {
    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)
  })

  it('is never created transparent', () => {
    // `transparent: true` removes WS_THICKFRAME on Windows and with it every
    // native window behaviour, Aero Snap first among them.
    expect(mainWindowOptions).not.toContain('transparent')
  })

  it('keeps the thick frame Aero Snap requires', () => {
    // Stated explicitly rather than left to the default, so the requirement is
    // visible here and pinned by this test.
    expect(mainWindowOptions).toContain('thickFrame: true')
  })

  it('still hands the caption to Windows 11 where the OS honours the overlay', () => {
    expect(mainWindowOptions).toContain('titleBarOverlay')
    expect(mainWindowOptions).toContain('supportsNativeCaption')
  })
})
