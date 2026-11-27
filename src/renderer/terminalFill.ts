/**
 * Fill the terminal pane edge to edge — for any TUI.
 *
 * xterm.js sizes its grid with `floor()`, so a pane that is not an exact
 * multiple of the cell keeps a remainder — up to a full cell of height and a
 * full cell of width. Every CSS padding here is already zero and the terminal
 * theme is deliberately transparent so the pane's glass reads through the
 * shell, so a remainder is visible: a full-screen TUI paints its own background
 * from row 1 to row `rows` and stops, leaving glass where the shell should be.
 * opencode is the visible case; any full-screen TUI (htop, vim, lazydocker)
 * has the same contract, so the fix lives here and not in a per-app workaround.
 *
 * The two edges are closed by two different mechanisms, because they have
 * different quanta:
 *
 * - **Width** is continuous. The column count is the floor fit at the base
 *   metrics — the honest density for the box — and the font scales a hair so
 *   exactly that many columns span the box. Glyph rasterisers do this daily; a
 *   13px font at 13.05px is invisible, and the column count never changes, so
 *   the PTY is untouched by the width pass.
 * - **Height** is a lattice. The cell height is a whole *device* pixel
 *   (`floor(ceil(charHeight * dpr) * lineHeight)`), so `rows * cell` can only
 *   land on multiples of that integer, and a pane's device height is rarely
 *   one — 566 CSS px at dpr 1.25 is 707.5 device px, which no product of a
 *   sane cell and an integer row count comes within two pixels of. Pitch
 *   search (stretching the line height until the lattice meets the edge)
 *   closes some boxes and cannot close most; clipping the last row past the
 *   edge closes others and cuts descenders. Neither is the contract.
 *
 *   So the height pass stops fighting the lattice: rows are the honest floor
 *   fit at the user's own line height, the terminal element is anchored to the
 *   pane's *bottom* edge by the caller, and the remainder — always less than
 *   one row, sitting *above* the first row — is painted by the caller with the
 *   TUI's own background, sampled from its cells. The shell's last row (a
 *   TUI's status bar) sits exactly on the pane's bottom edge, the band above
 *   the first row is the same colour as the first row, and nothing is clipped.
 *   A plain shell samples no background, so the band stays glass and the
 *   terminal reads exactly as it did before.
 *
 * The model rests on how this xterm (5.5.0, DOM renderer) derives cells —
 * `DomRenderer._updateDimensions`, confirmed against the live renderer:
 *
 *     device.char.width  = charWidth * dpr
 *     device.char.height = ceil(charHeight * dpr)
 *     device.cell.width  = device.char.width + round(letterSpacing)   // 0 here
 *     device.cell.height = floor(device.char.height * lineHeight)
 *     css.cell.height    = device.cell.height / dpr        // fractional, exact
 *     css.canvas.height  = round(device.cell.height * rows / dpr)
 *
 * Pure math in, options out. The caller applies the choice, anchors the
 * element, and measures the screen xterm actually produced — so this function
 * can never desync the PTY below the box's honest floor fit, whatever the
 * floating point does.
 */
export interface TerminalFillInput {
  /** Host content box, CSS px (fractional allowed). */
  hostWidth: number
  hostHeight: number
  /** The user's own size settings — the tune is relative to these. */
  baseFontSize: number
  baseLineHeight: number
  /**
   * xterm's own natural cell at the base size, CSS px. Read from
   * `_charSizeService`, never re-measured here: it is the number xterm will
   * use, and a canvas that disagrees by a hundredth of a pixel is enough to
   * drop a column.
   */
  charWidth: number
  charHeight: number
  /** `devicePixelRatio`; xterm derives the cell height in device pixels. */
  dpr: number
  /**
   * When present, the plan keeps exactly this grid and only tunes the font for
   * it. That is the settle path: the grid already reached the PTY during the
   * gesture, and the post-settle font tune must not move it. When absent — the
   * track path — the plan chooses the grid freely.
   */
  cols?: number
  rows?: number
}

export interface TerminalFillChoice {
  fontSize: number
  lineHeight: number
  cols: number
  rows: number
  /**
   * The cell height in whole device px this choice's grid is laid out at,
   * after the font tune. The caller sizes the anchored terminal element from
   * it: `round(cellDev * rows / dpr)` is exactly the screen xterm produces.
   */
  cellDev: number
  /**
   * The `.xterm-screen` box this choice should produce, CSS px. Upstream's
   * own expressions, so a prediction cannot drift from the renderer through
   * a tidier rearrangement of the same arithmetic.
   */
  screenWidth: number
  screenHeight: number
  /**
   * The band the floor fit leaves above the first row, CSS px — always less
   * than one cell. The caller paints it with the TUI's own background and
   * anchors the grid to the bottom edge, so the pane reads filled edge to
   * edge without a clipped glyph anywhere.
   */
  overshoot: number
}

/**
 * Largest relative font tune the fill may apply — a sanity cap, not a
 * decline: the tune only ever needs a few percent for a pane of sane width
 * (the remainder is under one cell), so this binds solely on degenerate
 * grids, where a visibly different size would be worse than a strip.
 */
export const TUNE_LIMIT = 0.12

/** A cell is a whole device pixel, so a screen within this of the prediction
 *  is the screen the model said it would get. */
export const FILL_EPSILON = 0.75

/** An exact quotient can read one low through float error, and a column lost
 *  that way is a column the PTY never asked to lose. */
const FLOOR_EPSILON = 1e-9

const FALLBACK_COLS = 2
const FALLBACK_ROWS = 1

export function chooseTerminalFill(input: TerminalFillInput): TerminalFillChoice {
  const {
    hostWidth,
    hostHeight,
    baseFontSize,
    baseLineHeight,
    charWidth,
    charHeight,
    dpr
  } = input
  const fixedCols = input.cols !== undefined ? Math.max(FALLBACK_COLS, Math.floor(input.cols) || 0) : null
  const fixedRows = input.rows !== undefined ? Math.max(FALLBACK_ROWS, Math.floor(input.rows) || 0) : null
  const fallback = (): TerminalFillChoice => ({
    fontSize: baseFontSize,
    lineHeight: baseLineHeight,
    cols: fixedCols ?? FALLBACK_COLS,
    rows: fixedRows ?? FALLBACK_ROWS,
    // No valid geometry to predict from; the caller's verify cannot pass on a
    // zero, so it keeps the grid and the base metrics, which is the only
    // honest answer here.
    cellDev: 0,
    screenWidth: 0,
    screenHeight: 0,
    overshoot: 0
  })
  if (
    !Number.isFinite(hostWidth) ||
    !Number.isFinite(hostHeight) ||
    !Number.isFinite(baseFontSize) ||
    !Number.isFinite(baseLineHeight) ||
    !Number.isFinite(charWidth) ||
    !Number.isFinite(charHeight) ||
    !Number.isFinite(dpr) ||
    hostWidth <= 0 ||
    hostHeight <= 0 ||
    baseFontSize <= 0 ||
    baseLineHeight <= 0 ||
    charWidth <= 0 ||
    charHeight <= 0 ||
    dpr <= 0
  ) {
    return fallback()
  }

  // ---- width -------------------------------------------------------------
  // The column count is the floor fit at the base metrics — the honest
  // density for the box — and the font then scales a hair so exactly that
  // many columns span the box. The aim is a quarter pixel *under* the
  // boundary: the rounding bucket is half a pixel wide, so the screen still
  // lands on `hostWidth` while the quotient cannot creep up a column.
  const cols = fixedCols ?? Math.max(FALLBACK_COLS, Math.floor(hostWidth / charWidth + FLOOR_EPSILON))
  const spanned = charWidth * cols
  const targetWidth = hostWidth - 0.25
  if (!(spanned > 0) || !(targetWidth > 0)) return fallback()
  const rawScale = targetWidth / spanned
  const scale = Math.min(1 + TUNE_LIMIT, Math.max(1 - TUNE_LIMIT, rawScale))
  const fontSize = baseFontSize * scale
  // Upstream's expression, not `charWidth * scale * cols`: the two differ by
  // an ulp, and an ulp is enough to change which side of `.5` a `round()`
  // lands on — which would make the prediction disagree with the renderer
  // exactly when it mattered.
  const screenWidth = Math.round((charWidth * scale * dpr * cols) / dpr)
  if (!(screenWidth > 0)) return fallback()

  // ---- height ------------------------------------------------------------
  // The char height is a whole device px, and the cell is the user's own line
  // height over it — no pitch search, no stretched rows: the terminal has to
  // keep reading as the terminal the user configured. The grid is the honest
  // floor fit at that cell; the remainder is the caller's band to paint, and
  // the anchor puts it above the first row where nothing lives.
  const charHDev = Math.ceil(charHeight * scale * dpr)
  if (!(charHDev > 0)) return fallback()
  const cellDev = Math.max(1, Math.floor(charHDev * baseLineHeight))
  const rows = fixedRows ?? Math.max(FALLBACK_ROWS, Math.floor((hostHeight * dpr) / cellDev + FLOOR_EPSILON))
  if (!(rows > 0)) return fallback()
  const screenHeight = Math.round((cellDev * rows) / dpr)
  if (!(screenHeight > 0)) return fallback()

  return {
    fontSize,
    lineHeight: baseLineHeight,
    cols,
    rows,
    cellDev,
    screenWidth,
    screenHeight,
    overshoot: Math.max(0, hostHeight - screenHeight)
  }
}
