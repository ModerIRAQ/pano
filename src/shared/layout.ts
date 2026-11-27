/**
 * Pane placement. A direct port of `MainWindow.ComputeLayout`.
 *
 * Shared rather than main-only: the renderer runs it every frame to position the
 * DOM panes, and the main process runs the same function for the `/layout`
 * control endpoint so an external caller sees exactly what the user sees.
 */
import { AI_BAR_HEIGHT, TITLE_BAR_HEIGHT, type PaneRect } from './types'

export interface LayoutInput {
  width: number
  height: number
  paneCount: number
  /** uid of the pane in focus mode, or null for the normal grid. */
  focusedUid: string | null
  gridPadding: number
  gridGap: number
  titleBarVisible: boolean
  aiBarVisible: boolean
  /**
   * The capsule's reserved strip, measured from the window's bottom edge: its
   * CSS offset plus its rendered height. The renderer measures both; do not
   * treat this as the capsule's height alone.
   */
  aiBarHeight?: number
  /**
   * Width of a docked workspace rail, measured by the rail itself. 0 when the
   * rail floats (or is closed), which is the default. Mirrors `bottomReserved`
   * for the capsule: a docked surface reserves a band so panes never sit under it.
   */
  leftReserved?: number
  /**
   * Interactive vertical split ratio (e.g. 0.65 for 65% left / 35% right).
   * Applies to Focus Mode and 2-pane splits.
   */
  splitRatio?: number
}

/**
 * Vertical band reserved at the bottom for the agent capsule.
 *
 * `aiBarHeight` is the capsule's own strip measured from the window's bottom
 * edge — its CSS offset plus its height, both read live by the renderer — and
 * the band adds one frame margin (the grid padding) above it. That makes the
 * pane-to-capsule gap equal the pane-to-title-bar gap: the whole outer frame is
 * the padding token, and the gap token only ever spaces panes from each other.
 * Lower the capsule in CSS and the panes follow it down instead of the gap
 * silently growing.
 */
export function bottomReserved(input: Pick<LayoutInput, 'gridPadding' | 'gridGap' | 'aiBarVisible' | 'aiBarHeight'>): number {
  const padding = Math.max(0, input.gridPadding)
  if (!input.aiBarVisible) return padding
  const barHeight = input.aiBarHeight ?? AI_BAR_HEIGHT
  return Math.max(padding, barHeight + padding)
}

/**
 * Canvas order for a pane list, focus-aware.
 *
 * The layout function is indexed: its `rect[0]` *is* the focus slot, and the
 * callers map each pane to a rect by position. So the focused pane has to be
 * *rotated into slot 0* before layout, and every consumer has to do it the
 * same way — the layout hook, the canvas's mapping, the drag hit-test and the
 * control API. The one function lives here so there is a single literal for
 * the contract.
 *
 * A focus uid that is not in the list (closed pane, another workspace) is
 * ignored and the canvas order passes through: focus never outlives its pane.
 */
export function orderVisiblePanes(uids: string[], focusedUid: string | null): string[] {
  if (!focusedUid || !uids.includes(focusedUid)) return uids
  return [focusedUid, ...uids.filter((uid) => uid !== focusedUid)]
}

export function computeLayout(input: LayoutInput): PaneRect[] {
  const { paneCount } = input
  if (paneCount <= 0) return []

  const padding = Math.max(0, input.gridPadding)
  const pad = Math.max(0, input.gridGap)
  const topReserved = (input.titleBarVisible ? TITLE_BAR_HEIGHT : 0) + padding
  const bottom = bottomReserved(input)
  const leftReserved = padding + Math.max(0, input.leftReserved ?? 0)
  const rightReserved = padding

  const areaW = Math.max(0, input.width - leftReserved - rightReserved)
  const areaH = Math.max(0, input.height - topReserved - bottom)

  // ---- focus mode: focused pane takes the left 65%, the rest stack right ----
  if (input.focusedUid) {
    const others = Math.max(0, paneCount - 1)
    /*
     * A lone focused pane is the whole room.
     *
     * Focus mode with one pane used to reserve the empty 35% side column —
     * a third of the canvas of nothing next to a full-sized pane. With no
     * side stack the focused pane spans the area: the column only exists
     * when it will be filled.
     */
    const solo = others === 0
    const ratio = Math.max(0.25, Math.min(0.85, input.splitRatio ?? 0.65))
    const focusWidth = solo ? areaW : areaW * ratio
    const sideWidth = areaW - focusWidth
    const sideCellH = others > 0 ? (areaH - pad * (others - 1)) / others : 0

    const rects: PaneRect[] = []
    let sideIndex = 0
    for (let i = 0; i < paneCount; i++) {
      if (i === 0) {
        rects.push({
          x: leftReserved,
          y: topReserved,
          width: solo ? areaW : Math.max(200, focusWidth - pad),
          height: Math.max(120, areaH)
        })
        continue
      }
      rects.push({
        x: leftReserved + focusWidth,
        y: topReserved + sideIndex * (sideCellH + pad),
        width: Math.max(120, sideWidth),
        height: Math.max(80, sideCellH)
      })
      sideIndex++
    }
    return rects
  }

  // ---- 2-pane split with custom ratio (defaults to 50/50) -------------------
  if (paneCount === 2) {
    const ratio = Math.max(0.2, Math.min(0.8, input.splitRatio ?? 0.5))
    const w1 = Math.round((areaW - pad) * ratio)
    const w2 = areaW - pad - w1
    return [
      { x: leftReserved, y: topReserved, width: Math.max(120, w1), height: Math.max(80, areaH) },
      { x: leftReserved + w1 + pad, y: topReserved, width: Math.max(120, w2), height: Math.max(80, areaH) }
    ]
  }

  // ---- normal grid --------------------------------------------------------
  /*
   * The frame margin is the padding already removed from the area; the gap
   * sits only *between* cells. That keeps the two rhythms independent: the
   * outer frame (title bar, window edges, agent capsule) reads as padding and
   * even, while panes space themselves by the gap. Insetting every cell by the
   * gap — which this did before — doubled the inner spacing *and* added it to
   * the frame, so the outer margin and the inner gap were never the same
   * number and could not be tuned separately.
   */
  const cols = Math.ceil(Math.sqrt(paneCount))
  const rows = Math.ceil(paneCount / cols)
  const cellW = (areaW - pad * (cols - 1)) / cols
  const cellH = (areaH - pad * (rows - 1)) / rows

  const rects: PaneRect[] = []
  for (let r = 0; r < rows; r++) {
    const countInRow = Math.min(cols, paneCount - r * cols)
    // Partial rows are centred, not left-aligned.
    const rowSpan = countInRow * cellW + pad * (countInRow - 1)
    const rowStart = leftReserved + (areaW - rowSpan) / 2
    for (let c = 0; c < countInRow; c++) {
      rects.push({
        x: rowStart + c * (cellW + pad),
        y: topReserved + r * (cellH + pad),
        width: Math.max(120, cellW),
        height: Math.max(80, cellH)
      })
    }
  }
  return rects
}

/**
 * Which grid slot a point falls in. Falls back to the nearest cell centre when
 * the pointer is in a gutter, so a drop is never rejected for being 3 px off.
 * Returns -1 when the point is outside the canvas entirely.
 */
export function indexFromPoint(
  point: { x: number; y: number },
  rects: PaneRect[],
  canvas: { width: number; height: number }
): number {
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i]
    if (point.x >= r.x && point.x <= r.x + r.width && point.y >= r.y && point.y <= r.y + r.height) {
      return i
    }
  }

  const cols = Math.ceil(Math.sqrt(rects.length))
  const rows = Math.ceil(rects.length / cols)
  const cellW = canvas.width / cols
  const cellH = canvas.height / rows
  if (cellW <= 0 || cellH <= 0) return -1

  const col = Math.min(cols - 1, Math.max(0, Math.floor(point.x / cellW)))
  const row = Math.min(rows - 1, Math.max(0, Math.floor(point.y / cellH)))
  const candidate = row * cols + col
  if (candidate < 0 || candidate >= rects.length) return -1

  const target = rects[candidate]
  const cx = target.x + target.width / 2
  const cy = target.y + target.height / 2
  if (Math.hypot(point.x - cx, point.y - cy) <= Math.max(cellW, cellH)) return candidate
  return -1
}

/** 48 px of slack around the canvas so an edge drag still registers a drop. */
export function isInsideDropRegion(
  point: { x: number; y: number },
  canvas: { width: number; height: number },
  slack = 48
): boolean {
  return (
    point.x >= -slack &&
    point.y >= -slack &&
    point.x <= canvas.width + slack &&
    point.y <= canvas.height + slack
  )
}

export function rectsEqual(a: PaneRect | null, b: PaneRect | null): boolean {
  if (!a || !b) return a === b
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}
