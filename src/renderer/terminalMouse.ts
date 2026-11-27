/**
 * Mouse interaction helpers for terminal panes.
 *
 * Implements the baseline mouse reporting contract for TUIs (opencode, vim, micro,
 * lazygit, htop, etc.) across both Unix DECSET modes and Windows Console applications
 * running under ConPTY.
 */

export interface TerminalMetrics {
  cols: number
  rows: number
  charWidth: number
  charHeight: number
  elementLeft: number
  elementTop: number
}

/**
 * True when the app asked for mouse reporting or is running in the alternate screen buffer.
 * Covers both Unix TUIs (DECSET 1000/1002/1003) and Windows Console TUIs (ENABLE_MOUSE_INPUT).
 */
export function appWantsMouse(
  mouseTrackingMode: string | undefined,
  bufferType: 'normal' | 'alternate'
): boolean {
  return (mouseTrackingMode !== undefined && mouseTrackingMode !== 'none') || bufferType === 'alternate'
}

/** Map standard mouse buttons to SGR codes (Left: 0, Middle: 1, Right: 2). */
export function getSgrButton(button: number): number {
  switch (button) {
    case 0:
      return 0
    case 1:
      return 1
    case 2:
      return 2
    default:
      return 0
  }
}

/** Compute SGR modifier bitmask (Shift: 4, Alt: 8, Ctrl: 16). */
export function getSgrMods(mods: { shiftKey: boolean; altKey: boolean; ctrlKey: boolean }): number {
  return (mods.shiftKey ? 4 : 0) | (mods.altKey ? 8 : 0) | (mods.ctrlKey ? 16 : 0)
}

/** Format SGR mouse sequence: ESC[<{code};{col+1};{row+1}{M|m}. */
export function formatSgrMouse(code: number, col: number, row: number, release: boolean): string {
  return `\x1b[<${code};${col + 1};${row + 1}${release ? 'm' : 'M'}`
}

/**
 * Calculates 0-based (col, row) from client pixel coordinates relative to the terminal element,
 * clamped to [0, cols - 1] and [0, rows - 1].
 */
export function getCellCoordinates(
  clientX: number,
  clientY: number,
  metrics: TerminalMetrics
): { col: number; row: number } {
  const col = Math.max(
    0,
    Math.min(metrics.cols - 1, Math.floor((clientX - metrics.elementLeft) / metrics.charWidth))
  )
  const row = Math.max(
    0,
    Math.min(metrics.rows - 1, Math.floor((clientY - metrics.elementTop) / metrics.charHeight))
  )
  return { col, row }
}

/**
 * Checks whether pointer movement exceeds the drag threshold (quarter of a cell or >= 4px).
 * When exceeded during an app mouse session, the session cancels and converts to local text selection.
 */
export function exceedsDragThreshold(
  pressX: number,
  pressY: number,
  currentX: number,
  currentY: number,
  charWidth: number,
  charHeight: number
): boolean {
  const dx = currentX - pressX
  const dy = currentY - pressY
  const w = Math.min(charWidth, charHeight)
  const threshold = Math.max(16, (w * w) / 16)
  return dx * dx + dy * dy >= threshold
}
