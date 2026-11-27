import type { PaneRect } from '@shared/types'

/**
 * Where a pane parks while its workspace is off screen.
 *
 * Off-canvas rather than null: `PaneFrame` only unmounts on a null rect, and
 * unmounting a terminal pane is what kills its PTY. A real rectangle keeps the
 * pane, its xterm instance and its native browser view alive and measurable.
 *
 * The size is preserved from the pane's current rect: a parked pane that keeps
 * its dimensions never fires its ResizeObserver on the way out or back, so
 * nothing reaches ConPTY and normal-buffer TUIs stay anchored where they were.
 * A re-park is therefore identity in size — `setPaneRects` dedupes the write.
 */
export function parkRect(current: PaneRect | null | undefined): PaneRect {
  return {
    x: -20000,
    y: -20000,
    width: current?.width ?? 900,
    height: current?.height ?? 600
  }
}
