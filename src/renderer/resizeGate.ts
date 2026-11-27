/**
 * Collapse a burst of xterm grid changes into the single PTY resize the child
 * should see.
 *
 * A fill pass touches the grid more than once: it resets to the base metrics,
 * fits, then applies the tuned metrics and fits again — two `term.onResize`
 * events a few microseconds apart, each of which used to go straight to
 * `window.pano.terminal.resize`. Conpty saw both, and a full-screen TUI such as
 * opencode answered both: a render at the wrong (base) grid, immediately chased
 * by the right one. That double render is what read as a resize glitch — the
 * pane box had already landed, but the terminal flashed a layout that never
 * should have existed.
 *
 * The gate keeps the last grid of the current tick and sends once, on a
 * microtask. Fills are synchronous, so every intermediate grid of one fill is
 * known before the microtask runs; genuine later resizes (a second settle, a
 * zoom) are separate ticks and still go through.
 *
 * `suppress()` holds all notes without scheduling a send. `resume()` flushes
 * the last held note, if any. This lets `fillNow` block the base-reset resize
 * from reaching the PTY — only the final tuned grid is sent.
 */
export interface ResizeGate {
  note(cols: number, rows: number): void
  /** Hold all notes; no send fires until `resume()`. */
  suppress(): void
  /** Release the hold and flush the last held grid, if any. */
  resume(): void
  dispose(): void
}

export function createResizeGate(send: (cols: number, rows: number) => void): ResizeGate {
  let pending: { cols: number; rows: number } | null = null
  let scheduled = false
  let disposed = false
  let suppressed = false
  return {
    note(cols: number, rows: number): void {
      if (disposed) return
      pending = { cols, rows }
      if (suppressed || scheduled) return
      scheduled = true
      queueMicrotask(() => {
        scheduled = false
        if (disposed || suppressed || !pending) return
        const next = pending
        pending = null
        send(next.cols, next.rows)
      })
    },
    suppress(): void {
      suppressed = true
    },
    resume(): void {
      suppressed = false
      if (disposed || !pending) return
      const next = pending
      pending = null
      scheduled = false
      send(next.cols, next.rows)
    },
    dispose(): void {
      disposed = true
      pending = null
      scheduled = false
    }
  }
}
