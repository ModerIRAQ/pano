/**
 * Pane geometry.
 *
 * The layout algorithm is the port of `MainWindow.ComputeLayout` (see
 * `src/main/layout.ts`, which the control API and the tests share). This hook
 * runs it against the live canvas size and pushes the resulting rects to the
 * store *and* to the main process, so the DOM pane and the native
 * `WebContentsView` are always describing the same rectangle.
 *
 * The browser rect push is throttled to one per animation frame: during a
 * spring-driven relayout the rect changes every frame, and 60 IPC calls per
 * second per browser pane is exactly the kind of chatter that makes a
 * frameless window feel heavy.
 */
import { useEffect, useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { computeLayout, orderVisiblePanes, type LayoutInput } from '@shared/layout'
import { selectVisiblePanes, useStore, type PaneView } from '@renderer/state/store'
import { parkRect } from '@renderer/util/parking'

export function usePaneLayout(): void {
  const canvas = useStore((s) => s.canvas)
  const settings = useStore((s) => s.settings)
  // selectVisiblePanes builds a new array on every call; without a shallow
  // comparison this hook would re-render the whole pane tree on every store write.
  const panes = useStore(useShallow(selectVisiblePanes))
  /** Every pane, so the ones outside the active workspace can be parked. */
  const allPanes = useStore(useShallow((s) => s.paneOrder.map((uid) => s.panes[uid]).filter((p) => !!p)))
  const focusedPaneUid = useStore((s) => s.focusedPaneUid)
  const setPaneRects = useStore((s) => s.setPaneRects)
  /** Width of a docked rail; 0 while it floats. */
  const railInset = useStore((s) => s.railInset)
  /** The slot a dragged pane would land in; drives the drag's preview layout. */
  const dropTargetIndex = useStore((s) => s.dropTargetIndex)

  const paneKey = panes.map((p) => p.uid).join(',')
  const draggingUid = panes.find((p) => p.isDragging)?.uid ?? null
  const selectedWorkspaceUid = useStore((s) => s.selectedWorkspaceUid)
  const splitRatio = useStore((s) => (selectedWorkspaceUid ? s.splitRatios[selectedWorkspaceUid] : undefined))
  const visibleUids = useMemo(() => new Set(panes.map((p) => p.uid)), [panes])
  const hiddenPanes = useMemo(
    () => allPanes.filter((p) => !visibleUids.has(p.uid)),
    [allPanes, visibleUids]
  )

  useEffect(() => {
    /*
     * Focus must be owned by a pane that is actually here.
     *
     * The focused uid outlives its pane otherwise: closing the focused pane,
     * or switching to a workspace without it, would leave every layout after
     * this one arranged around a ghost — a hole on the left and the surviving
     * panes stacked beside it. A stale uid falls back to the normal grid.
     */
    const visibleUids = panes.map((p) => p.uid)
    const focusedUid =
      focusedPaneUid && visibleUids.includes(focusedPaneUid) ? focusedPaneUid : null
    // The focused pane owns slot 0; layout geometry is indexed by slot.
    let order = orderVisiblePanes(visibleUids, focusedUid)

    /*
     * A drag in flight previews the layout *after* the drop.
     *
     * The grid is computed with the dragged pane sitting in its target slot,
     * so every other pane occupies (and springs to) the arrangement the drop
     * will produce — the dragged pane itself keeps the pointer-driven rect.
     * Focus-mode drags never get this far: PaneFrame refuses the grab while
     * focus is active, so under a drag `order` is the plain canvas order and
     * slot indices line up with the hit-test's list exactly.
     */
    if (draggingUid && dropTargetIndex !== null) {
      const withoutDragged = order.filter((uid) => uid !== draggingUid)
      const target = Math.max(0, Math.min(dropTargetIndex, withoutDragged.length))
      withoutDragged.splice(target, 0, draggingUid)
      order = withoutDragged
    }

    const input: LayoutInput = {
      width: canvas.width,
      height: canvas.height,
      paneCount: order.length,
      focusedUid,
      splitRatio,
      gridPadding: settings.gridPadding,
      gridGap: settings.gridGap,
      titleBarVisible: canvas.titleBarVisible,
      aiBarVisible: canvas.aiBarVisible,
      aiBarHeight: canvas.aiBarHeight,
      // Read from the store, not the render closure. The rail's measure effect
      // is a child effect and publishes `railInset` before this one runs in the
      // same commit, so the closure still holds 0 on the first real pass
      // (observed live: store 302, closure 0). The dep re-run would fix it a
      // render later; reading the store makes the first pass correct outright.
      leftReserved: useStore.getState().railInset
    }

    // Panes belonging to another workspace stay mounted but park off-canvas.
    // Their rect must stay a real rectangle — `PaneFrame` only unmounts on a
    // null rect, so nulling it would tear down the terminal and kill its PTY.
    const parked: Record<string, NonNullable<PaneView['rect']>> = {}
    for (const pane of hiddenPanes) {
      // Park at the pane's own size: an unchanged parked rect dedupes to a
      // no-op, and no size change means no ResizeObserver → no ConPTY resize
      // on the way out or back in.
      parked[pane.uid] = parkRect(useStore.getState().panes[pane.uid]?.rect)
    }

    if (input.width <= 0 || input.height <= 0 || panes.length === 0) {
      setPaneRects(parked)
      if (panes.length === 0) setPaneRects({})
      return
    }

    const rects = computeLayout(input)
    const byUid: Record<string, NonNullable<PaneView['rect']>> = { ...parked }
    order.forEach((uid, index) => {
      const rect = rects[index]
      if (!rect) return
      // A pane being dragged keeps the pointer-driven rect; everything else
      // previews the slot it would land in once the drop fires.
      if (draggingUid === uid) return
      byUid[uid] = rect
    })

    setPaneRects(byUid)
  }, [
    canvas.width,
    canvas.height,
    canvas.titleBarVisible,
    canvas.aiBarVisible,
    canvas.aiBarHeight,
    paneKey,
    focusedPaneUid,
    splitRatio,
    draggingUid,
    dropTargetIndex,
    settings.gridPadding,
    settings.gridGap,
    railInset,
    setPaneRects
  ])

  useEffect(() => {
    // Depends only on `paneKey`, never on the pane array itself. That array is a
    // fresh reference on every store write, so a dependency on it would make
    // `patchPane(isPlacing: false)` re-arm this timer forever — a render loop.
    const pending = useStore
      .getState()
      .paneOrder.filter((uid) => useStore.getState().panes[uid]?.isPlacing)
    if (!pending.length) return
    const timer = window.setTimeout(() => {
      for (const uid of pending) useStore.getState().patchPane(uid, { isPlacing: false })
    }, 260)
    return () => window.clearTimeout(timer)
  }, [paneKey])

  // The canvas element — and therefore its size — is owned and measured by
  // WorkspaceCanvas with a ResizeObserver. This hook only consumes the size, so
  // there is no measurement here to keep in sync.
}
