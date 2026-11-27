/**
 * The terminal fills its pane edge to edge, keeps the line spacing it was
 * configured with, and a resize reflows the TUI exactly once.
 *
 * xterm.js sizes its grid with `floor()`, and the cell height is a whole
 * *device* pixel, so `rows * cell` is a lattice: a pane whose device height is
 * not on it — 566 CSS px at dpr 1.25 is 707.5 device px, which no sane cell
 * times an integer row count comes within two pixels of — keeps a remainder
 * of up to one row. A full-screen TUI paints its own background from row 1 to
 * row `rows` and stops, so a remainder at the *bottom* reads as a band of
 * mismatched colour under the shell's status bar: the "padding" that is not
 * padding (every CSS padding here is already zero, and the terminal theme is
 * transparent so the pane's glass reads through).
 *
 * The contract this file pins is therefore not "the lattice meets the edge" —
 * pitch search cannot make that true, and clipping the last row past the edge
 * to force it cuts descenders. It is:
 *
 *  - the grid is the honest floor fit at the user's own line height, which
 *    the fill never moves (stretching the pitch to fill is the bug, not the
 *    fix);
 *  - the caller anchors that grid to the pane's *bottom* edge and sizes the
 *    terminal element to exactly the screen the grid produces, so the shell's
 *    last row is the pane's last row;
 *  - the remainder — always less than one row, above the first row — is
 *    painted with the TUI's own background, sampled from its cells, so the
 *    pane reads filled edge to edge and a plain shell keeps the pane's glass;
 *  - the width is closed continuously by the sub-percent font tune, so the
 *    columns span the box exactly;
 *  - the settle half (the font tune, once motion stops) never moves the grid
 *    or the cell: one gesture, one PTY resize, one render.
 *
 * The oracle below is a transcription of `DomRenderer._updateDimensions` and
 * the screen box, written from the shipped bundle (xterm 5.5.0) rather than
 * from the implementation, so "the prediction matches reality" is a real
 * assertion and not the implementation agreeing with itself.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  chooseTerminalFill,
  FILL_EPSILON,
  TUNE_LIMIT,
  type TerminalFillChoice,
  type TerminalFillInput
} from '../src/renderer/terminalFill'

type Box = { width: number; height: number }
type Grid = { cols: number; rows: number }
/** The derived cell, in device pixels. */
type Cell = { devW: number; devH: number }

/**
 * `DomRenderer._updateDimensions`, verbatim from the 5.5.0 bundle.
 * `letterSpacing` is 0 in this app (set in the Terminal constructor), so the
 * cell width is the char width.
 */
function xtermCell(o: {
  charWidth: number
  charHeight: number
  dpr: number
  fontSize: number
  baseFontSize: number
  lineHeight: number
}): Cell {
  const scale = o.fontSize / o.baseFontSize
  const charDevW = o.charWidth * scale * o.dpr
  const charDevH = Math.ceil(o.charHeight * scale * o.dpr)
  return { devW: charDevW, devH: Math.floor(charDevH * o.lineHeight) }
}

/** `.xterm-screen`'s box once the renderer has resized to `grid`. The CSS cell
 *  height is an exact division, so the rows sit on a fractional pitch and the
 *  canvas height is the product rounded to a CSS pixel. */
function xtermScreen(cell: Cell, grid: Grid, dpr: number): Box {
  return {
    width: Math.round((cell.devW * grid.cols) / dpr),
    height: Math.round((cell.devH * grid.rows) / dpr)
  }
}

interface Scenario {
  box: Box
  charWidth: number
  charHeight: number
  dpr?: number
  baseFontSize?: number
  baseLineHeight?: number
}

interface RunResult {
  /** The track half: it chose the grid. */
  track: TerminalFillChoice
  /** The settle half: the font tune only, at the grid handed to it. */
  settle: TerminalFillChoice
  /** The screen the settle half's metrics + grid actually produce. */
  screen: Box
  /** The cell the settle half's metrics actually derive. */
  cell: Cell
}

/** What the pipeline does: plan freely (track), hand the grid to the settle
 *  half pinned, and let xterm do whatever xterm does. */
function run(s: Scenario): RunResult {
  const dpr = s.dpr ?? 1
  const baseFontSize = s.baseFontSize ?? 13
  const baseLineHeight = s.baseLineHeight ?? 1.2
  const common: Omit<TerminalFillInput, 'cols' | 'rows'> = {
    hostWidth: s.box.width,
    hostHeight: s.box.height,
    baseFontSize,
    baseLineHeight,
    charWidth: s.charWidth,
    charHeight: s.charHeight,
    dpr
  }
  const track = chooseTerminalFill(common)
  const settle = chooseTerminalFill({ ...common, cols: track.cols, rows: track.rows })
  const cell = xtermCell({
    charWidth: s.charWidth,
    charHeight: s.charHeight,
    dpr,
    fontSize: settle.fontSize,
    baseFontSize,
    lineHeight: settle.lineHeight
  })
  return { track, settle, cell, screen: xtermScreen(cell, settle, dpr) }
}

describe('the settle half never moves the grid or the cell', () => {
  it('returns exactly the grid it was pinned to', () => {
    for (const dpr of [1, 1.25, 2]) {
      for (const width of [317, 437, 640, 1021]) {
        for (const height of [211, 480, 566, 588, 620, 1044]) {
          const r = run({ box: { width, height }, charWidth: 7.61, charHeight: 14.672, dpr })
          const where = `${width}x${height} @${dpr}x`
          // The whole contract: one gesture, one render. If the settle can
          // come back with a different grid, the PTY hears a second resize and
          // the TUI renders twice — the glitch this split exists to kill.
          expect(r.settle.cols, where).toBe(r.track.cols)
          expect(r.settle.rows, where).toBe(r.track.rows)
          // And the pitch: the tune re-rasters the char box, which is exactly
          // what could step xterm's ceiled char height and move the cell under
          // the shell. It must not.
          expect(r.settle.cellDev, where).toBe(r.track.cellDev)
        }
      }
    }
  })

  it('keeps the line spacing the terminal was configured with', () => {
    // The fill's whole history of strip-chasing started with stretching the
    // line height to force the lattice onto the pane edge. The line spacing is
    // the user's terminal, not a filling mechanism: every plan, track or
    // settle, comes back with exactly the base line height.
    for (const dpr of [1, 1.25, 1.5, 2]) {
      for (const height of [211, 480, 566, 588, 620, 763, 1044]) {
        const r = run({ box: { width: 453, height }, charWidth: 7.617, charHeight: 15, dpr })
        const where = `${height} @${dpr}x`
        expect(r.track.lineHeight, where).toBe(1.2)
        expect(r.settle.lineHeight, where).toBe(1.2)
      }
    }
  })

  it('the settle half pins the grid in the caller, not just in the model', () => {
    // The model returns the grid it was given — and the caller must apply the
    // settle with exactly that grid: `term.resize(term.cols, term.rows)` is a
    // no-op that cannot reach the PTY. Reaching for a fit addon instead would
    // re-propose from xterm's rounded cell, whose two-division arithmetic can
    // floor one low at an exact boundary — a grid that drifts is a second
    // resize waiting to happen.
    const source = readFileSync(
      join(process.cwd(), 'src/renderer/components/TerminalPane.tsx'),
      'utf8'
    )
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1')
    const fill = source.slice(source.indexOf('function fillNow'), source.indexOf('function refitNow'))
    expect(fill).toContain('term.resize(term.cols, term.rows)')
    expect(fill, 'the settle must never re-propose the grid').not.toContain('fit.fit()')
  })
})

describe('the fill covers the pane', () => {
  it('fills the width exactly and leaves less than one row of band', () => {
    for (const dpr of [1, 1.25, 2]) {
      for (let width = 200; width <= 1400; width += 37) {
        for (let height = 200; height <= 1200; height += 53) {
          const box = { width, height }
          const r = run({ box, charWidth: 7.83, charHeight: 15.61, dpr })
          const where = `${width}x${height} @${dpr}x`
          // The prediction is what xterm produces — the caller sizes the
          // anchored element from it, so a drift here is a visible seam.
          expect(r.screen.width, where).toBe(r.settle.screenWidth)
          expect(r.screen.height, where).toBe(r.settle.screenHeight)
          // Nothing may exceed the pane: the remainder is painted above the
          // first row, never clipped past the bottom edge.
          expect(r.screen.width, where).toBeLessThanOrEqual(width + FILL_EPSILON)
          expect(r.screen.height, where).toBeLessThanOrEqual(height + FILL_EPSILON)
          // The width tune is continuous, so the columns span the box exactly
          // whenever the needed scale is inside the sanity cap.
          if (width / (7.83 * r.track.cols) <= 1 + TUNE_LIMIT) {
            expect(r.screen.width, where).toBe(width)
          }
          // The height remainder is the band the caller paints: never negative
          // (the grid is anchored to the bottom edge, so a negative remainder
          // would be a clip), and never a whole row (then the floor fit chose
          // one row too few).
          const band = height - r.screen.height
          expect(band, where).toBeGreaterThanOrEqual(-FILL_EPSILON)
          expect(band, where).toBeLessThan(r.cell.devH / dpr)
        }
      }
    }
  })

  it('lays the honest floor fit at the tuned cell', () => {
    for (const dpr of [1, 1.25, 2]) {
      for (const height of [300, 480, 566, 588, 620, 763, 1044]) {
        const box = { width: 900, height }
        const r = run({ box, charWidth: 7.8, charHeight: 15.6, dpr })
        const where = `${height} @${dpr}x`
        const rows = Math.floor((height * dpr) / r.settle.cellDev + 1e-9)
        expect(r.settle.rows, where).toBe(rows)
        expect(r.screen.height, where).toBe(Math.round((r.settle.cellDev * rows) / dpr))
      }
    }
  })

  it('fills the pane it actually shipped broken (437x588 at dpr 1.25)', () => {
    // Measured off the running app: two panes of 437x588, Cascadia at 13px, a
    // natural cell of 7.61 x 14.672. The width tune spans the box exactly; the
    // 33-row grid at 22 device px lands 581, and the 7px band above the first
    // row is the caller's to paint — bottom-anchored, so the shell's last row
    // is the pane's last row.
    const r = run({
      box: { width: 437, height: 588 },
      charWidth: 7.61,
      charHeight: 14.672,
      dpr: 1.25
    })
    expect(r.screen.width).toBe(437)
    expect(r.settle.cellDev).toBe(22)
    expect(r.settle.rows).toBe(33)
    expect(r.screen.height).toBe(581)
    expect(r.settle.lineHeight).toBe(1.2)
  })

  it('fills the opencode pane from the live geometry', () => {
    // The reported defect, measured on the dev profile with opencode running:
    // 453x620 at dpr 1.25, Cascadia at 13px, natural cell 7.617 x 15.0. The
    // grid is 35 rows of 22 device px = 616; the 4px lattice remainder is the
    // painted band, and the status bar sits on the pane's bottom edge because
    // the element is anchored there.
    const r = run({
      box: { width: 453, height: 620 },
      charWidth: 7.617,
      charHeight: 15,
      dpr: 1.25
    })
    expect(r.screen.width).toBe(453)
    expect(r.settle.cellDev).toBe(22)
    expect(r.settle.rows).toBe(35)
    expect(r.screen.height).toBe(616)
    expect(620 - r.screen.height).toBeLessThan(r.cell.devH / 1.25)
  })

  it('anchors the grid to the bottom edge and paints the band', () => {
    // The two mechanisms the lattice cannot provide: the terminal element is
    // anchored to the pane's bottom edge and sized to exactly the screen the
    // grid produces, and the band above the first row carries the TUI's own
    // background, sampled from its cells. Without the anchor the remainder
    // sits under the shell's status bar — the reported defect; without the
    // paint it is a band of glass.
    const source = readFileSync(
      join(process.cwd(), 'src/renderer/components/TerminalPane.tsx'),
      'utf8'
    )
    expect(source).toContain("anchored.style.inset = 'auto 0 0 0'")
    expect(source).toContain('function sizeElement(')
    expect(source).toContain('function sampleTuiBackground(')
    expect(source).toContain('sampleTuiBackground(host)')
    // And the line height is never expressed as anything but the base: a
    // pitch-stretching fill is the bug this contract replaced.
    expect(source).not.toContain('lineHeightForCell')
    const writes = source.match(/options\.lineHeight = [^\n]+/g) ?? []
    expect(writes.length).toBeGreaterThan(0)
    for (const write of writes) expect(write).toContain('BASE_LINE_HEIGHT')
  })

  it('falls back to the base metrics on degenerate input, grid untouched', () => {
    for (const input of [{ hostWidth: 0, hostHeight: 0 }, { hostWidth: -50, hostHeight: 300 }]) {
      const choice = chooseTerminalFill({
        ...input,
        baseFontSize: 13,
        baseLineHeight: 1.2,
        charWidth: input.hostWidth > 0 ? 7.8 : 0,
        charHeight: 15.6,
        dpr: 1.25,
        cols: 57,
        rows: 33
      })
      expect(choice.fontSize).toBe(13)
      expect(choice.lineHeight).toBe(1.2)
      // The pin holds even in the fallback: the settle cannot move the grid.
      expect(choice.cols).toBe(57)
      expect(choice.rows).toBe(33)
      // No geometry to predict from, so the caller's verify cannot pass —
      // it keeps the base metrics, which is the only honest outcome here.
      expect(choice.screenWidth).toBe(0)
      expect(choice.screenHeight).toBe(0)
    }
  })
})
