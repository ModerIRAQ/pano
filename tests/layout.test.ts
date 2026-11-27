/**
 * Pane geometry. The Avalonia build specified `ComputeLayout` in
 * `MainWindow.axaml.cs`; these tests pin the same numbers so a refactor cannot
 * silently change the grid. The frame rhythm is deliberate: the outer margin is
 * the padding token (16), the spacing between panes the gap token (8), and the
 * pane-to-capsule and pane-to-title-bar gaps are both the padding.
 */
import { describe, expect, it } from 'vitest'
import {
  bottomReserved,
  computeLayout,
  indexFromPoint,
  isInsideDropRegion,
  orderVisiblePanes
} from '../src/shared/layout'
import { AI_BAR_HEIGHT } from '../src/shared/types'

const base = {
  width: 1000,
  height: 800,
  gridPadding: 16,
  gridGap: 8,
  titleBarVisible: false,
  aiBarVisible: false
}

describe('computeLayout — normal grid', () => {
  it('returns nothing for no panes', () => {
    expect(computeLayout({ ...base, paneCount: 0, focusedUid: null })).toEqual([])
  })

  it('gives a single pane the whole area, inset by the frame only', () => {
    const [rect] = computeLayout({ ...base, paneCount: 1, focusedUid: null })
    const areaW = 1000 - 32
    const areaH = 800 - 32
    expect(rect.x).toBe(16)
    expect(rect.y).toBe(16)
    expect(rect.width).toBe(areaW)
    expect(rect.height).toBe(areaH)
  })

  it('lays four panes out 2x2 with one gap between the cells', () => {
    const rects = computeLayout({ ...base, paneCount: 4, focusedUid: null })
    expect(rects).toHaveLength(4)
    // cols = ceil(sqrt(4)) = 2; the frame is the padding (16) and the gap (8)
    // only spaces cells from each other, so each cell is (area - gap) / 2.
    const areaW = 1000 - 32
    const areaH = 800 - 32
    const cellW = (areaW - 8) / 2
    const cellH = (areaH - 8) / 2
    expect(rects[0].x).toBe(16)
    expect(rects[1].x).toBe(16 + cellW + 8)
    expect(rects[2].y).toBe(16 + cellH + 8)
    expect(rects[0].width).toBe(cellW)
    expect(rects[0].height).toBe(cellH)
    // The four panes exactly tile the area, with no overlap and no leftover.
    expect(rects[3].x + rects[3].width).toBeCloseTo(16 + areaW, 6)
    expect(rects[3].y + rects[3].height).toBeCloseTo(16 + areaH, 6)
  })

  it('centres a partial final row rather than left-aligning it', () => {
    // 5 panes -> cols 3, rows 2; the second row holds 2 and must be centred.
    const rects = computeLayout({ ...base, paneCount: 5, focusedUid: null })
    expect(rects).toHaveLength(5)
    const areaW = 1000 - 32
    const cellW = (areaW - 2 * 8) / 3
    const rowSpan = 2 * cellW + 8
    expect(rects[3].x).toBeCloseTo(16 + (areaW - rowSpan) / 2, 6)
  })

  it('gives a single pane the full row even though cols would be 1', () => {
    const rects = computeLayout({ ...base, paneCount: 3, focusedUid: null })
    // cols = ceil(sqrt(3)) = 2, rows = 2, last row holds 1 -> centred
    const areaW = 1000 - 32
    const cellW = (areaW - 8) / 2
    expect(rects[2].x).toBeCloseTo(16 + (areaW - cellW) / 2, 6)
  })

  it('never produces a pane smaller than the 120x80 floor', () => {
    const rects = computeLayout({ ...base, width: 300, height: 200, paneCount: 16, focusedUid: null })
    for (const rect of rects) {
      expect(rect.width).toBeGreaterThanOrEqual(120)
      expect(rect.height).toBeGreaterThanOrEqual(80)
    }
  })
})

describe('computeLayout — focus mode', () => {
  it('gives the focused pane 65% and stacks the rest down the right', () => {
    const rects = computeLayout({ ...base, paneCount: 3, focusedUid: 'a' })
    const areaW = 1000 - 32
    const focusWidth = areaW * 0.65
    // The gap lives between the focus column and the stack, not around them.
    expect(rects[0].width).toBeCloseTo(focusWidth - 8, 6)
    expect(rects[1].x).toBeCloseTo(16 + focusWidth, 6)
    expect(rects[1].width).toBeCloseTo(areaW - focusWidth, 6)
    // The two side panes split the full height evenly, one gap between them.
    const areaH = 800 - 32
    expect(rects[1].height).toBeCloseTo((areaH - 8) / 2, 6)
    expect(rects[2].y).toBeCloseTo(16 + (areaH - 8) / 2 + 8, 6)
  })

  it('gives a lone focused pane the whole area, not 65% with a dead column', () => {
    const [rect] = computeLayout({ ...base, paneCount: 1, focusedUid: 'a' })
    expect(rect.x).toBe(16)
    expect(rect.width).toBeCloseTo(1000 - 32, 6)
    expect(rect.height).toBeCloseTo(800 - 32, 6)
  })

  it('applies a 200px floor to the focused pane', () => {
    const [rect] = computeLayout({ ...base, width: 260, height: 300, paneCount: 1, focusedUid: 'a' })
    expect(rect.width).toBeGreaterThanOrEqual(200)
    expect(rect.height).toBeGreaterThanOrEqual(120)
  })
})

describe('orderVisiblePanes — the focus slot contract', () => {
  it('puts the focused pane in slot 0 and keeps the rest in canvas order', () => {
    expect(orderVisiblePanes(['a', 'b', 'c'], 'b')).toEqual(['b', 'a', 'c'])
  })

  it('is the canvas order when nothing is focused', () => {
    expect(orderVisiblePanes(['a', 'b', 'c'], null)).toEqual(['a', 'b', 'c'])
  })

  it('falls back to the canvas order for a focus uid that is not present', () => {
    // Focus never outlives its pane: a stale uid must not reshape the grid.
    expect(orderVisiblePanes(['a', 'b', 'c'], 'ghost')).toEqual(['a', 'b', 'c'])
  })

  it('is an identity list for a single pane', () => {
    expect(orderVisiblePanes(['solo'], 'solo')).toEqual(['solo'])
  })

  it('keeps the rotated order stable across repeated calls', () => {
    expect(orderVisiblePanes(orderVisiblePanes(['a', 'b', 'c'], 'c'), 'c')).toEqual(orderVisiblePanes(['a', 'b', 'c'], 'c'))
  })
})

describe('computeLayout — reserved bands', () => {
  it('reserves the title bar only while it is visible', () => {
    const withoutBar = computeLayout({ ...base, paneCount: 1, focusedUid: null, titleBarVisible: false })
    const withBar = computeLayout({ ...base, paneCount: 1, focusedUid: null, titleBarVisible: true })
    expect(withBar[0].y - withoutBar[0].y).toBe(40)
  })

  it('reserves the agent capsule band below the grid', () => {
    const withoutBar = computeLayout({ ...base, paneCount: 1, focusedUid: null, aiBarVisible: false })
    const withBar = computeLayout({ ...base, paneCount: 1, focusedUid: null, aiBarVisible: true })
    // padding (16) -> capsule strip (66) + the same 16 frame margin
    expect(withoutBar[0].height - withBar[0].height).toBe(AI_BAR_HEIGHT)
  })

  it('reserves a measured left band for a docked rail', () => {
    const without = computeLayout({ ...base, paneCount: 1, focusedUid: null })
    const withRail = computeLayout({ ...base, paneCount: 1, focusedUid: null, leftReserved: 252 })
    expect(withRail[0].x - without[0].x).toBe(252)
    expect(without[0].width - withRail[0].width).toBe(252)
  })

  it('treats a missing or negative left reservation as zero', () => {
    const without = computeLayout({ ...base, paneCount: 1, focusedUid: null })
    const negative = computeLayout({ ...base, paneCount: 1, focusedUid: null, leftReserved: -100 })
    expect(negative[0].x).toBe(without[0].x)
    expect(negative[0].width).toBe(without[0].width)
  })

  it('never reserves less than the grid padding', () => {
    expect(bottomReserved({ gridPadding: 16, gridGap: 8, aiBarVisible: false })).toBe(16)
    expect(
      bottomReserved({ gridPadding: 4, gridGap: 0, aiBarVisible: false })
    ).toBe(4)
  })

  it('reserves the measured capsule strip plus the frame margin', () => {
    expect(
      bottomReserved({ gridPadding: 16, gridGap: 8, aiBarVisible: true, aiBarHeight: 90 })
    ).toBe(90 + 16)
  })
})

describe('drop hit-testing', () => {
  const rects = computeLayout({ ...base, paneCount: 4, focusedUid: null })

  it('finds the slot under a point', () => {
    expect(indexFromPoint({ x: rects[1].x + 10, y: rects[0].y + 10 }, rects, base)).toBe(1)
    expect(indexFromPoint({ x: rects[3].x + 10, y: rects[2].y + 10 }, rects, base)).toBe(3)
  })

  it('snaps to the nearest cell centre when the pointer is in a gutter', () => {
    // 2 px above the second row, far to the right: inside the second column.
    const gutter = { x: rects[1].x + 5, y: rects[0].y + rects[0].height + 2 }
    expect(indexFromPoint(gutter, rects, base)).toBe(1)
  })

  it('rejects a point far outside the canvas', () => {
    expect(indexFromPoint({ x: -5000, y: -5000 }, rects, base)).toBe(-1)
  })

  it('accepts a point just outside the canvas, within the drop slack', () => {
    const canvas = { width: 1000, height: 800 }
    expect(isInsideDropRegion({ x: -20, y: -20 }, canvas)).toBe(true)
    expect(isInsideDropRegion({ x: 1020, y: 820 }, canvas)).toBe(true)
    expect(isInsideDropRegion({ x: -200, y: 400 }, canvas)).toBe(false)
  })
})

describe('computeLayout — degenerate input', () => {
  it('does not throw for a zero-sized canvas', () => {
    const rects = computeLayout({ ...base, width: 0, height: 0, paneCount: 2, focusedUid: null })
    expect(rects).toHaveLength(2)
    for (const rect of rects) {
      expect(Number.isFinite(rect.x)).toBe(true)
      expect(rect.width).toBeGreaterThanOrEqual(120)
    }
  })

  it('treats a negative padding as zero rather than inverting the layout', () => {
    const rects = computeLayout({ ...base, gridPadding: -50, gridGap: -10, paneCount: 1, focusedUid: null })
    expect(rects[0].x).toBe(0)
  })

  it('uses the default strip before the renderer has measured one', () => {
    expect(
      bottomReserved({ gridPadding: 16, gridGap: 8, aiBarVisible: true, aiBarHeight: undefined })
    ).toBe(AI_BAR_HEIGHT + 16)
  })
})
