/**
 * Follow a pane's box live; tune once motion stops.
 *
 * One signal, two costs, deliberately different cadences.
 *
 * `track` is a plain grid fit — arithmetic over the host's box, no font work —
 * and it runs *synchronously* inside the ResizeObserver callback. The callback
 * fires after layout and before paint, so the frame that first shows the new
 * box already shows a terminal fitted to it. The old path armed only a debounced
 * fill, which left opencode painting its old grid inside the new box for the
 * whole gesture plus the quiet period: a stale band at the bottom of the pane
 * and a TUI that waited for the size to "stabilise" before it rendered — the
 * user's broken behaviour.
 *
 * `fill` is the font/row tune, and it re-rasters every cell it touches, so it
 * must not run per frame. It runs once on the leading edge of a gesture (so a
 * lone jump is final in its first painted frame) and, if the size kept moving,
 * once more on a short quiet timer: each resize restarts it, last write wins.
 * Fifty milliseconds is the gap no spring in flight ever exceeds between
 * frames — motion keeps postponing, stillness lets go.
 */
export interface ResizeCoordinator {
  /** The ResizeObserver callback: track now, schedule the tune. */
  resize(): void
  /** Cancel the pending tune and silence later resizes. */
  dispose(): void
}

export interface ResizeCoordinatorDeps {
  /** Fit the grid to the box now — synchronous and cheap. */
  track: () => void
  /** Apply the font/row tune — expensive, at most once per quiet period. */
  fill: () => void
  /** False while the host is hidden or zero-sized; tracking it would be wrong. */
  measurable: () => boolean
  /** Quiet period before the tune, ms. */
  settleMs?: number
}

export function createResizeCoordinator(deps: ResizeCoordinatorDeps): ResizeCoordinator {
  const settleMs = deps.settleMs ?? 50
  let timer: ReturnType<typeof setTimeout> | 0 = 0
  let disposed = false
  /** A resize landed after the last tune, so the box is not what it was tuned for. */
  let stale = false
  return {
    resize(): void {
      if (disposed) return
      const measurable = deps.measurable()
      /*
       * The first resize after a quiet period tunes *now*, in the same
       * callback. A pane's content is pinned to its destination rect, so a
       * glide or a layout change arrives as one jump, not a stream — waiting
       * 50 ms to tune it re-rastered every cell right as the TUI's repaint
       * landed, a visible second shift after the first. Tuning up front means
       * the first frame that shows the new box is already final. A continuous
       * drag still tunes only on its leading edge and again at rest, because
       * every later event inside the window just marks the tune stale.
       */
      const leading = timer === 0
      if (measurable) deps.track()
      if (leading) {
        deps.fill()
        stale = false
      } else {
        stale = true
      }
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = 0
        if (disposed) return
        if (stale) {
          stale = false
          deps.fill()
        }
      }, settleMs)
    },
    dispose(): void {
      disposed = true
      if (timer) clearTimeout(timer)
      timer = 0
    }
  }
}
