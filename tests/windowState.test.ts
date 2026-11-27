/**
 * Window-state restore.
 *
 * The feature is one line of convenience until a monitor is unplugged: a saved
 * rectangle on a display that no longer exists restores the window into the
 * void, and the app becomes unreachable. `clampToDisplays` is that guard, and
 * it is pure precisely so the off-screen cases can be a test instead of a
 * support report.
 */
import { describe, expect, it } from 'vitest'
import type { BrowserWindow } from 'electron'
import {
  captureWindowState,
  clampToDisplays,
  fitChildSize,
  parseWindowState,
  type SavedWindowState,
  type WindowBounds
} from '../src/main/windowState'

const state = (patch: Partial<SavedWindowState> = {}): SavedWindowState => ({
  x: 100,
  y: 100,
  width: 1200,
  height: 760,
  maximized: false,
  fullScreen: false,
  ...patch
})

const primary = { workArea: { x: 0, y: 0, width: 1920, height: 1080 } }
const secondary = { workArea: { x: 1920, y: 0, width: 1280, height: 1024 } }

describe('parseWindowState', () => {
  it('rejects anything that is not a full numeric rectangle', () => {
    expect(parseWindowState(null)).toBeNull()
    expect(parseWindowState('nope')).toBeNull()
    expect(parseWindowState({ x: 1, y: 2, width: 3 })).toBeNull()
    expect(parseWindowState({ x: 1, y: 2, width: '3', height: 4 })).toBeNull()
    expect(parseWindowState({ x: 0, y: 0, width: 0, height: 100 })).toBeNull()
    expect(parseWindowState({ x: Number.NaN, y: 0, width: 100, height: 100 })).toBeNull()
  })

  it('accepts a full rectangle and coerces the flags', () => {
    expect(parseWindowState({ x: 1, y: 2, width: 3, height: 4 })).toEqual({
      x: 1,
      y: 2,
      width: 3,
      height: 4,
      maximized: false,
      fullScreen: false
    })
    expect(parseWindowState({ x: 1, y: 2, width: 3, height: 4, maximized: true, fullScreen: true })).toMatchObject({
      maximized: true,
      fullScreen: true
    })
  })
})

describe('clampToDisplays', () => {
  it('leaves a window that is already on a display untouched', () => {
    const saved = state()
    expect(clampToDisplays(saved, [primary])).toEqual(saved)
  })

  it('falls back when no display can hold the window', () => {
    // The saved monitor is gone: coordinates far outside every connected display.
    expect(clampToDisplays(state({ x: 6000, y: 200 }), [primary])).toBeNull()
  })

  it('rejects a window that barely peeks onto a display', () => {
    // 40 px of the window overlaps horizontally — not enough to grab and drag.
    expect(clampToDisplays(state({ x: 1880, y: 400 }), [primary])).toBeNull()
  })

  it('picks the display with the largest overlap and moves the window inside it', () => {
    // Straddling both displays, but mostly on the secondary.
    const straddling = state({ x: 1500, y: 300, width: 1000, height: 600 })
    const clamped = clampToDisplays(straddling, [primary, secondary])
    expect(clamped).not.toBeNull()
    expect(clamped!.x).toBeGreaterThanOrEqual(1920)
    expect(clamped!.x + clamped!.width).toBeLessThanOrEqual(1920 + 1280)
  })

  it('shrinks a window that is larger than the display it lands on', () => {
    const huge = state({ x: 0, y: 0, width: 4000, height: 3000 })
    const clamped = clampToDisplays(huge, [primary])
    expect(clamped).toEqual({ ...huge, width: 1920, height: 1080 })
  })

  it('keeps the minimum size on a tiny display rather than collapsing', () => {
    const tiny = { workArea: { x: 0, y: 0, width: 640, height: 400 } }
    const clamped = clampToDisplays(state({ x: 10, y: 10 }), [tiny])
    expect(clamped).not.toBeNull()
    expect(clamped!.width).toBeGreaterThanOrEqual(720)
    expect(clamped!.x).toBe(0)
  })
})

describe('captureWindowState', () => {
  /** Ducks the members `captureWindowState` reads; the real type is not needed. */
  const fakeWindow = (options: {
    destroyed?: boolean
    minimized?: boolean
    maximized?: boolean
    fullScreen?: boolean
    bounds?: WindowBounds
  }): BrowserWindow =>
    ({
      isDestroyed: () => options.destroyed ?? false,
      isMinimized: () => options.minimized ?? false,
      isMaximized: () => options.maximized ?? false,
      isFullScreen: () => options.fullScreen ?? false,
      getBounds: () => options.bounds ?? { x: 40, y: 60, width: 1200, height: 760 }
    }) as unknown as BrowserWindow

  it('captures the live rectangle while the window is genuinely windowed', () => {
    const captured = captureWindowState(fakeWindow({}), null)
    expect(captured).toEqual({ x: 40, y: 60, width: 1200, height: 760, maximized: false, fullScreen: false })
  })

  it('keeps the last windowed rectangle while maximized, and records the flag', () => {
    const last = { x: 100, y: 120, width: 900, height: 600 }
    const captured = captureWindowState(fakeWindow({ maximized: true }), last)
    expect(captured).toMatchObject({ ...last, maximized: true, fullScreen: false })
  })

  it('keeps the last windowed rectangle while fullscreen', () => {
    const last = { x: 100, y: 120, width: 900, height: 600 }
    const captured = captureWindowState(fakeWindow({ fullScreen: true }), last)
    expect(captured).toMatchObject({ ...last, maximized: false, fullScreen: true })
  })

  it('refuses to save a maximized window with no known-good rectangle', () => {
    // The garbage case a frameless window can produce: a window that has never
    // been in normal state reports zeros, and a zeroed restore rect would strand
    // the next launch.
    expect(
      captureWindowState(fakeWindow({ maximized: true, bounds: { x: 0, y: 0, width: 0, height: 0 } }), null)
    ).toBeNull()
  })

  it('never captures a minimised window', () => {
    expect(captureWindowState(fakeWindow({ minimized: true }), null)).toBeNull()
  })
})

describe('fitChildSize', () => {
  const design = { width: 1120, height: 780 }

  it('scales down with a small parent, keeping a visible margin', () => {
    expect(fitChildSize({ width: 900, height: 620 }, design, null)).toEqual({ width: 666, height: 508 })
  })

  it('caps at the design size on a large parent', () => {
    expect(fitChildSize({ width: 2560, height: 1440 }, design, null)).toEqual(design)
  })

  it('never opens below the usable floor', () => {
    expect(fitChildSize({ width: 500, height: 400 }, design, null)).toEqual({ width: 640, height: 440 })
  })

  it('keeps a deliberately smaller remembered size', () => {
    expect(fitChildSize({ width: 1600, height: 1000 }, design, { width: 900, height: 600 })).toEqual({
      width: 900,
      height: 600
    })
  })

  it('shrinks a remembered size that no longer fits the parent', () => {
    expect(fitChildSize({ width: 900, height: 620 }, design, { width: 1400, height: 979 })).toEqual({
      width: 666,
      height: 508
    })
  })

  it('lifts a remembered size below the floor', () => {
    expect(fitChildSize({ width: 1600, height: 1000 }, design, { width: 400, height: 300 })).toEqual({
      width: 640,
      height: 440
    })
  })
})
