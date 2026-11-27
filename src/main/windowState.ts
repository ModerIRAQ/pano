/**
 * Window geometry persistence.
 *
 * This is Electron-only state — the Avalonia build hard-forces fullscreen on
 * every launch and has no bounds store — so it lives in its own file beside
 * `agent-state.json`, not in the portable settings blob.
 *
 * The half that matters is `clampToDisplays`: restoring a window to the
 * coordinates of a monitor that has since been unplugged is the classic way a
 * "remember my window" feature makes the app unreachable. A saved rectangle is
 * only trusted when it still overlaps a connected display by enough to grab.
 */
import type { BrowserWindow } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { Log } from './util/log'

export interface WindowRect {
  x: number
  y: number
  width: number
  height: number
}

export interface SavedWindowState extends WindowRect {
  maximized: boolean
  fullScreen: boolean
}

export interface DisplayRect {
  workArea: WindowRect
}

export const MIN_WINDOW_WIDTH = 720
export const MIN_WINDOW_HEIGHT = 480

/** How much of the window must land on a display to trust a restore. */
const MIN_VISIBLE_WIDTH = 96
const MIN_VISIBLE_HEIGHT = 48

export function parseWindowState(raw: unknown): SavedWindowState | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  for (const key of ['x', 'y', 'width', 'height'] as const) {
    const value = record[key]
    if (typeof value !== 'number' || !Number.isFinite(value)) return null
  }
  if ((record.width as number) < 1 || (record.height as number) < 1) return null
  return {
    x: record.x as number,
    y: record.y as number,
    width: record.width as number,
    height: record.height as number,
    maximized: record.maximized === true,
    fullScreen: record.fullScreen === true
  }
}

/** The visible intersection of two rectangles, clamped at zero. */
function visibleOverlap(state: WindowRect, area: WindowRect): { w: number; h: number } {
  const w = Math.min(state.x + state.width, area.x + area.width) - Math.max(state.x, area.x)
  const h = Math.min(state.y + state.height, area.y + area.height) - Math.max(state.y, area.y)
  return { w: Math.max(0, w), h: Math.max(0, h) }
}

/**
 * Fit a saved rectangle onto the displays that currently exist.
 *
 * Returns null when no display holds enough of the window to trust the
 * restore — the caller falls back to a fresh, centred window. Otherwise the
 * window is moved fully inside the display with the largest overlap and shrunk
 * to fit if that display is smaller than the saved size.
 */
export function clampToDisplays(state: SavedWindowState, displays: DisplayRect[]): SavedWindowState | null {
  let best: WindowRect | null = null
  let bestScore = 0
  for (const display of displays) {
    const visible = visibleOverlap(state, display.workArea)
    if (visible.w < MIN_VISIBLE_WIDTH || visible.h < MIN_VISIBLE_HEIGHT) continue
    const score = visible.w * visible.h
    if (score > bestScore) {
      bestScore = score
      best = display.workArea
    }
  }
  if (!best) return null

  const width = Math.max(MIN_WINDOW_WIDTH, Math.min(state.width, best.width))
  const height = Math.max(MIN_WINDOW_HEIGHT, Math.min(state.height, best.height))
  const x = Math.min(Math.max(state.x, best.x), Math.max(best.x, best.x + best.width - width))
  const y = Math.min(Math.max(state.y, best.y), Math.max(best.y, best.y + best.height - height))
  return { ...state, x, y, width, height }
}

/** A plain rectangle in window coordinates. */
export interface WindowBounds {
  x: number
  y: number
  width: number
  height: number
}

/** The settings dialog never opens below this, even on a tiny parent window. */
const MIN_CHILD_WIDTH = 640
const MIN_CHILD_HEIGHT = 440
/** The dialog's share of its parent window, width and height. */
const CHILD_WIDTH_FRACTION = 0.74
const CHILD_HEIGHT_FRACTION = 0.82

/**
 * The settings dialog's size for a given parent window.
 *
 * A fixed 1120x780 dialog is fine on a big window and swallows the whole app on
 * a small one — a slab with no trace of the window underneath. Instead the
 * dialog takes a fraction of its parent (74% wide, 82% tall), floored at a
 * usable minimum and capped at the design size, so the full-size case is
 * unchanged and the small end scales down with the app.
 *
 * A remembered size is honoured only inside that range: a deliberately smaller
 * dialog survives, but one saved large on a bigger parent still fits the parent
 * it is actually opening over. Pure so the arithmetic is a test, not a
 * screenshot.
 */
export function fitChildSize(
  parent: { width: number; height: number },
  design: { width: number; height: number },
  saved: { width: number; height: number } | null
): { width: number; height: number } {
  const floorW = Math.min(MIN_CHILD_WIDTH, design.width)
  const floorH = Math.min(MIN_CHILD_HEIGHT, design.height)
  const fitWidth = Math.max(floorW, Math.min(design.width, Math.round(parent.width * CHILD_WIDTH_FRACTION)))
  const fitHeight = Math.max(floorH, Math.min(design.height, Math.round(parent.height * CHILD_HEIGHT_FRACTION)))
  return {
    width: saved ? Math.max(floorW, Math.min(fitWidth, saved.width)) : fitWidth,
    height: saved ? Math.max(floorH, Math.min(fitHeight, saved.height)) : fitHeight
  }
}

/**
 * The current state to persist, or null while there is nothing sensible to write.
 *
 * Only a genuinely windowed window has a live rectangle worth recording: a
 * maximized, fullscreen or never-restored frameless window reports zeros or
 * work-area-sized values for its "normal" bounds, and saving those is how a
 * window-state feature starts restoring screen-sized windows or stranding
 * launches at 0,0. Everything that is not plainly windowed therefore keeps the
 * last known-good rectangle, fed in by the caller from its own move/resize
 * tracking, and a save without one is refused rather than written as garbage.
 */
export function captureWindowState(
  win: BrowserWindow,
  lastWindowed: WindowBounds | null
): SavedWindowState | null {
  if (!win || win.isDestroyed() || win.isMinimized()) return null
  const live = win.getBounds()
  const liveIsUsable = !win.isMaximized() && !win.isFullScreen() && live.width > 0 && live.height > 0
  const rect = liveIsUsable ? live : lastWindowed
  if (!rect || rect.width <= 0 || rect.height <= 0) return null
  return {
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    maximized: win.isMaximized(),
    fullScreen: win.isFullScreen()
  }
}

export class WindowStateStore {
  constructor(private readonly filePath: string) {}

  load(): SavedWindowState | null {
    try {
      return parseWindowState(JSON.parse(readFileSync(this.filePath, 'utf8')))
    } catch {
      return null
    }
  }

  save(state: SavedWindowState): void {
    try {
      writeFileSync(this.filePath, JSON.stringify(state))
    } catch (err) {
      Log.debug('Window: could not write the window state', err)
    }
  }
}
