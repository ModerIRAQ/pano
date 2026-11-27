import { describe, expect, it } from 'vitest'
import {
  appWantsMouse,
  getSgrButton,
  getSgrMods,
  formatSgrMouse,
  getCellCoordinates,
  exceedsDragThreshold
} from '../src/renderer/terminalMouse'

describe('terminal mouse baseline', () => {
  describe('appWantsMouse', () => {
    it('returns false for a normal shell with no mouse tracking', () => {
      expect(appWantsMouse('none', 'normal')).toBe(false)
      expect(appWantsMouse(undefined, 'normal')).toBe(false)
    })

    it('returns true when in alternate screen buffer (even without explicit DECSET mouse modes)', () => {
      // Windows Console apps (opencode, vim, micro, etc.) under ConPTY enter alt screen
      // and call SetConsoleMode(ENABLE_MOUSE_INPUT).
      expect(appWantsMouse('none', 'alternate')).toBe(true)
      expect(appWantsMouse(undefined, 'alternate')).toBe(true)
    })

    it('returns true when an explicit mouse tracking mode is set on normal buffer', () => {
      for (const mode of ['x10', 'vt200', 'drag', 'any']) {
        expect(appWantsMouse(mode, 'normal')).toBe(true)
      }
    })
  })

  describe('getSgrButton', () => {
    it('maps left, middle, right buttons to standard SGR codes', () => {
      expect(getSgrButton(0)).toBe(0) // Left
      expect(getSgrButton(1)).toBe(1) // Middle
      expect(getSgrButton(2)).toBe(2) // Right
    })
  })

  describe('getSgrMods', () => {
    it('maps modifiers to bitmask values (Shift: 4, Alt: 8, Ctrl: 16)', () => {
      expect(getSgrMods({ shiftKey: false, altKey: false, ctrlKey: false })).toBe(0)
      expect(getSgrMods({ shiftKey: true, altKey: false, ctrlKey: false })).toBe(4)
      expect(getSgrMods({ shiftKey: false, altKey: true, ctrlKey: false })).toBe(8)
      expect(getSgrMods({ shiftKey: false, altKey: false, ctrlKey: true })).toBe(16)
      expect(getSgrMods({ shiftKey: true, altKey: true, ctrlKey: true })).toBe(28)
    })
  })

  describe('formatSgrMouse', () => {
    it('formats press and release SGR escape sequences with 1-based coordinates', () => {
      // Press on col 0, row 0 with left click
      expect(formatSgrMouse(0, 0, 0, false)).toBe('\x1b[<0;1;1M')
      // Release on col 10, row 5 with left click
      expect(formatSgrMouse(0, 10, 5, true)).toBe('\x1b[<0;11;6m')
      // Wheel up (64) with Shift (4) -> 68
      expect(formatSgrMouse(68, 20, 15, false)).toBe('\x1b[<68;21;16M')
    })
  })

  describe('getCellCoordinates', () => {
    const metrics = {
      cols: 80,
      rows: 24,
      charWidth: 10,
      charHeight: 20,
      elementLeft: 100,
      elementTop: 50
    }

    it('computes 0-based col and row clamped to terminal dimensions', () => {
      // Point at (col: 5, row: 3) => clientX: 100 + 55, clientY: 50 + 70
      const cell = getCellCoordinates(155, 120, metrics)
      expect(cell).toEqual({ col: 5, row: 3 })

      // Point outside to the top-left (clamped to 0, 0)
      const topLeft = getCellCoordinates(50, 20, metrics)
      expect(topLeft).toEqual({ col: 0, row: 0 })

      // Point outside to bottom-right (clamped to cols - 1, rows - 1)
      const bottomRight = getCellCoordinates(2000, 2000, metrics)
      expect(bottomRight).toEqual({ col: 79, row: 23 })
    })
  })

  describe('exceedsDragThreshold', () => {
    it('returns false for small movements below drag threshold', () => {
      // charWidth 10, charHeight 20 -> min 10 -> min threshold 16px^2 (4px distance)
      expect(exceedsDragThreshold(100, 100, 102, 102, 10, 20)).toBe(false)
    })

    it('returns true when movement exceeds threshold', () => {
      // 5px distance -> 25px^2 >= 16px^2
      expect(exceedsDragThreshold(100, 100, 105, 100, 10, 20)).toBe(true)
      expect(exceedsDragThreshold(100, 100, 100, 106, 10, 20)).toBe(true)
    })
  })
})
