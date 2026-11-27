/**
 * The resize contract: track live, tune at settle.
 *
 * The bug this file exists to prevent: the pane's ResizeObserver only armed a
 * debounced `fillNow`, so while a box moved — and for the whole quiet period
 * after it — the terminal kept painting its old grid inside the new box. A
 * full-screen TUI such as opencode sat stale until settle, and the bottom of
 * the pane showed an empty band. The user called waiting for stability exactly
 * what it was: broken behaviour.
 *
 * Two costs share one signal, and they must not share a cadence:
 *
 *  - `track` (a plain grid fit, no font work) runs synchronously inside the
 *    observer callback — which fires after layout, before paint — so the frame
 *    that shows the new box already shows a matching terminal.
 *  - `fill` (the font/row tune) re-rasters every cell it touches, so it goes
 *    on a quiet timer, last write wins, once per settle.
 *
 * The TerminalPane wiring is pinned too: the observer must go through the
 * coordinator, and the old `fitSettle`-only path must be gone for good.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createResizeCoordinator } from '../src/renderer/resizeCoordinator'

/** Strip comments; the files explain the contract in prose and must not self-incriminate. */
const code = (relative: string): string =>
  readFileSync(join(__dirname, '..', relative), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('createResizeCoordinator', () => {
  it('tracks and tunes synchronously on a lone resize, with no second tune after', () => {
    const track = vi.fn()
    const fill = vi.fn()
    const coordinator = createResizeCoordinator({ track, fill, measurable: () => true })
    coordinator.resize()
    // A pinned pane's resize is one jump: it is final in the first painted frame.
    expect(track).toHaveBeenCalledTimes(1)
    expect(fill).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(200)
    expect(fill).toHaveBeenCalledTimes(1)
    coordinator.dispose()
  })

  it('a burst tunes on its leading edge and once more after the last resize', () => {
    const track = vi.fn()
    const fill = vi.fn()
    const coordinator = createResizeCoordinator({ track, fill, measurable: () => true })
    coordinator.resize()
    vi.advanceTimersByTime(40)
    coordinator.resize()
    vi.advanceTimersByTime(40)
    // 80ms since the first resize, but only 40 since the last: still in flight.
    expect(track).toHaveBeenCalledTimes(2)
    expect(fill).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(15)
    expect(fill).toHaveBeenCalledTimes(2)
    coordinator.dispose()
  })

  it('tunes again for a gesture that starts after a quiet period', () => {
    const track = vi.fn()
    const fill = vi.fn()
    const coordinator = createResizeCoordinator({ track, fill, measurable: () => true })
    coordinator.resize()
    vi.advanceTimersByTime(200)
    coordinator.resize()
    expect(fill).toHaveBeenCalledTimes(2)
    coordinator.dispose()
  })

  it('skips tracking a host that is not measurable, but still tunes', () => {
    const track = vi.fn()
    const fill = vi.fn()
    const coordinator = createResizeCoordinator({ track, fill, measurable: () => false })
    coordinator.resize()
    expect(track).not.toHaveBeenCalled()
    // The fill guards its own measurements; running it is harmless and a
    // host that becomes measurable in the window still gets its tune.
    expect(fill).toHaveBeenCalledTimes(1)
    coordinator.dispose()
  })

  it('dispose cancels the pending tune and silences later resizes', () => {
    const track = vi.fn()
    const fill = vi.fn()
    const coordinator = createResizeCoordinator({ track, fill, measurable: () => true })
    coordinator.resize()
    coordinator.resize()
    expect(fill).toHaveBeenCalledTimes(1)
    coordinator.dispose()
    vi.advanceTimersByTime(100)
    expect(fill).toHaveBeenCalledTimes(1)
    coordinator.resize()
    vi.advanceTimersByTime(100)
    expect(track).toHaveBeenCalledTimes(2)
    expect(fill).toHaveBeenCalledTimes(1)
  })

  it('honours a custom quiet period', () => {
    const track = vi.fn()
    const fill = vi.fn()
    const coordinator = createResizeCoordinator({ track, fill, measurable: () => true, settleMs: 10 })
    coordinator.resize()
    coordinator.resize()
    expect(fill).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(9)
    expect(fill).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(2)
    expect(fill).toHaveBeenCalledTimes(2)
    coordinator.dispose()
  })

  it('a resize during the settle window never lets two tunes overlap', () => {
    const track = vi.fn()
    const fill = vi.fn()
    const coordinator = createResizeCoordinator({ track, fill, measurable: () => true })
    for (let i = 0; i < 10; i++) {
      coordinator.resize()
      vi.advanceTimersByTime(10)
    }
    vi.advanceTimersByTime(100)
    expect(track).toHaveBeenCalledTimes(10)
    // One on the leading edge, one at rest — never one per frame.
    expect(fill).toHaveBeenCalledTimes(2)
    coordinator.dispose()
  })
})

describe('pinned terminal content', () => {
  const frame = code('src/renderer/components/PaneFrame.tsx')
  const css = readFileSync(join(__dirname, '..', 'src/renderer/styles/components.css'), 'utf8')

  it('writes the destination size imperatively, before the glide starts', () => {
    expect(frame).toContain("setProperty('--pin-w'")
    expect(frame).toContain("setProperty('--pin-h'")
    expect(frame).toContain("pane.kind === 'Terminal' ? ' is-pinned'")
  })

  it('sizes terminal content from the pin, not from the gliding card', () => {
    expect(css).toMatch(/\.pane-card\.is-pinned \.pane-content\s*\{[^}]*width:\s*var\(--pin-w/)
    expect(css).toMatch(/\.pane-card\.is-pinned \.pane-content\s*\{[^}]*var\(--pin-h/)
  })
})

describe('TerminalPane wiring', () => {
  const src = code('src/renderer/components/TerminalPane.tsx')

  it('observes the host through the coordinator, so the fit is synchronous', () => {
    expect(src).toContain('createResizeCoordinator')
    expect(src).toMatch(/new ResizeObserver\(\s*\(\)\s*=>\s*\{[^}]*coordinator\.resize\(\)/)
    // The observer is gated on `visible` so a parked pane never pushes a resize.
    expect(src).toContain('visibleRef.current')
  })

  it('no longer defers the fit itself — fitSettle is gone for good', () => {
    // The deferred-only path is what left opencode stale until settle; if it
    // comes back, the empty band during resize comes back with it.
    expect(src).not.toContain('fitSettle')
    expect(src).not.toContain('fitAtSettle')
  })

  it('disposes the coordinator with the terminal', () => {
    expect(src).toContain('coordinator.dispose()')
  })
})
