/**
 * Pane chrome: the glass card, its header, and drag-to-reorder.
 *
 * Everything that moves often is a compositor property: the drag offset, the
 * spawn scale and every fade are `transform`/`opacity`, so they run on the GPU
 * while the main thread is still parsing a PTY chunk. Geometry is the one
 * exception — `left`/`top` ride a spring (the glide below) so a reflow slides
 * the pane instead of teleporting it, and `width`/`height` ride that same
 * spring so a rail toggle or any grid reflow never snaps an edge while the
 * rest of the frame slides. That would once have made xterm.js resize its
 * canvas sixty times on the way; the fit guard below makes it land softly.
 */
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { animate, motion, useMotionValue, useReducedMotion, useSpring, useTransform, type MotionValue, type Transition } from 'motion/react'
import { computeLayout, isInsideDropRegion, indexFromPoint } from '@shared/layout'
import type { PaneKind, PaneRect } from '@shared/types'
import { useStore, type PaneView } from '@renderer/state/store'
import { Copy, Expand, Globe, MoreHorizontal, RotateCw, Shrink, X } from 'lucide-react'
import { ToolIcon, getToolBrand, getToolFormalName } from './ToolIcon'
import {
  DRAG_SPRING,
  LAYOUT_SPRING,
  PANE_BLOOM,
  PANE_CONTENT,
  PANE_EXIT,
  PANE_FADE,
  REDUCED_GLIDE,
  SPAWN_SPRING,
  SPAWN_STAGGER,
  useLayoutTransition
} from '@renderer/motion/springs'
import { BrowserPane } from './BrowserPane'
import type { SearchController } from './TerminalSearchBar'
import { TerminalPane, paneCopyHandlers, paneFocusHandlers, paneRestartHandlers, paneSearchHandlers } from './TerminalPane'
import { TerminalSearchBar } from './TerminalSearchBar'

interface Props {
  pane: PaneView
  visible: boolean
  active: boolean
  index: number
}

const DRAG_THRESHOLD = 4

/**
 * Per-kind identity accents (tokens.css). A six-pane canvas reads as kinds at
 * a glance — mint shells, teal browsers, violet tool panes — through the header
 * edge and glyph, never through a full saturated fill: colour this loud is for
 * *state* (busy, error), kind gets an edge.
 */
const KIND_ACCENT: Record<PaneKind, string> = {
  Terminal: 'var(--accent-terminal)',
  Browser: 'var(--accent-browser)',
  Pane: 'var(--accent-tool)'
}

/** The search bar reads this map so it never holds a reference to a dead pane. */
const getPaneSearch = (uid: string): SearchController | undefined =>
  paneSearchHandlers.get(uid) ? { find: paneSearchHandlers.get(uid)! } : undefined

export const PaneFrame = memo(function PaneFrame({ pane, visible, active, index }: Props) {
  const rect = pane.rect
  const canvas = useStore((s) => s.canvas)
  const transition = useLayoutTransition()

  const setActivePane = useStore((s) => s.setActivePane)
  const paneBusy = useStore((s) => s.paneBusy[pane.uid] ?? false)
  const patchPane = useStore((s) => s.patchPane)
  const removePane = useStore((s) => s.removePane)
  const toggleFocus = useStore((s) => s.toggleFocus)
  const setDropTargetIndex = useStore((s) => s.setDropTargetIndex)
  const focusedPaneUid = useStore((s) => s.focusedPaneUid)
  const copyWithFormatting = useStore((s) => s.settings.copyWithFormatting)

  const cardRef = useRef<HTMLDivElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [dragging, setDragging] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)

  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (e: PointerEvent): void => {
      const target = e.target as HTMLElement | null
      if (target?.closest('.pane-menu') || target?.closest('.pane-menu-trigger')) return
      setMenuOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setMenuOpen(false)
      }
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [menuOpen])
  /**
   * The drag's mechanism state, in one ref.
   *
   * `startX/startY` hold the card's base glide coordinates at pointer-down;
   * `slotRects` snapshots the stationary grid slots so sibling preview moves
   * never shift the hit-test targets; `targetIndex` is the slot the preview
   * would drop into; `lastInside` remembers whether the pointer is over the
   * canvas, so a release far outside cancels instead of reordering; `pressX/pressY`
   * gate the 4px threshold that separates a header click from a drag.
   */
  const dragState = useRef<{
    pressX: number
    pressY: number
    startX: number
    startY: number
    startW: number
    startH: number
    originLeft: number
    originTop: number
    slotRects: PaneRect[]
    targetIndex: number
    lastInside: boolean
    engaged: boolean
  } | null>(null)

  // 1:1 hardware-locked pointer offset on GPU transform, plus a dedicated lift
  // spring for tactile pick-up/set-down without cursor lag or tree re-renders.
  const dragX = useMotionValue(0)
  const dragY = useMotionValue(0)
  const dragLift = useSpring(1, DRAG_SPRING)

  /*
   * Spawn.
   *
   * `isPlacing` is true at creation and cleared ~260 ms later by `usePaneLayout`,
   * so it has to be latched here: this is a *mount* effect, and by the time the
   * pane has a rect the flag may already be gone.
   */
  const spawnedRef = useRef(pane.isPlacing)
  const spawned = spawnedRef.current

  /*
   * Scale is a motion value rather than an `initial`/`animate` pair on purpose.
   *
   * `style` owns `scale` for the drag lift, and a plain number in `style` wins
   * over `animate` — so a card that sets `scale: 1` while not dragging silently
   * cancels every spawn scale animation and the pane pops in at full size. One
   * motion value carries both: the spawn spring and the drag lift multiplied
   * together, leaving `animate` free for opacity alone.
   */
  const spawnScale = useMotionValue(spawned ? 0.9 : 1)
  const cardScale = useTransform([dragLift, spawnScale], ([l, s]: number[]) => l * s)

  const reduced = useReducedMotion()
  const spawnDelay = Math.min(index, 5) * SPAWN_STAGGER
  const spawnInstant = reduced ? { duration: 0.001 } : SPAWN_SPRING

  useEffect(() => {
    if (!spawned) return
    let settled = false
    const stop = (): void => {
      if (settled) return
      settled = true
    }
    const controls = animate(spawnScale, 1, { ...spawnInstant, delay: reduced ? 0 : spawnDelay })
    void controls.finished.then(stop).catch(() => undefined)
    return () => {
      controls.stop()
      stop()
    }
  }, [spawned, spawnScale, spawnInstant, spawnDelay, reduced])

  /*
   * The geometry glide.
   *
   * All four of left/top/width/height are animated explicitly — `useMotionValue`
   * for the live value, `animate()` to retarget it — rather than
   * `useSpring(number)`. A plain-number source does not track re-renders: the
   * spring's target stays at its initial value, so a pane jumped to its slot and
   * then slid straight back to the origin, stacking every pane in the top-left
   * corner. Retargeting also interrupts a glide in flight cleanly.
   *
   * Size animating was once considered unsafe for xterm.js ("it would resize the
   * canvas every frame"), but `FitAddon.fit()` already no-ops when the proposed
   * grid equals the current one — so a glide costs per-frame proposes and
   * resizes the canvas only where the integer column/row count actually
   * changes, which is a small handful of times across a ~300 ms spring. The
   * PTY rides `term.onResize`, so conpty sees the same cadence. The alternative
   * — a snapped width — is exactly the "jumping resize" the rail toggle used to
   * read as: the left edge gliding while the right edge teleported.
   *
   * Twenty-thousand-pixel moves (the spawn and parking rectangles) jump:
   * that is a teleport off-canvas, not a layout change.
   *
   * A layout effect, deliberately: passive effects run after paint, so a card
   * mounting in the commit that first carries a rect would paint one frame at
   * left/top 0 — the pane pile in the top-left corner — before the jump lands.
   * Pre-paint is where the first application belongs; the glides are untouched.
   */
  const glideSpring: Transition = reduced ? REDUCED_GLIDE : LAYOUT_SPRING
  const glideX = useMotionValue(rect?.x ?? 0)
  const glideY = useMotionValue(rect?.y ?? 0)
  const glideW = useMotionValue(rect?.width ?? 0)
  const glideH = useMotionValue(rect?.height ?? 0)
  const lastRect = useRef<{ x: number; y: number } | null>(null)
  const lastCanvas = useRef<{ width: number; height: number }>({
    width: canvas?.width ?? 0,
    height: canvas?.height ?? 0
  })

  /*
   * Geometry is written imperatively, and for a reason worth restating: motion
   * values bound through `style` do not reliably reach the element in this
   * shell. The failure mode is silent and exact: the
   * card mounts in the commit that first carries a rect, the jump runs before
   * motion's own style binding has subscribed, and the element is left at
   * left/top/width/height 0 — a zero-size card at the origin, i.e. no pane at
   * all — until something changes its rect again and a later `animate` happens
   * to land. (Toggling the pinned rail "fixed" a stuck launch exactly that way:
   * a new rect, a live binding, a visible pane.)
   *
   * The springs are untouched: `animate(glideX, …, glideSpring)` still drives
   * the values and jumps still teleport — this only owns the last hop, value
   * to style.
   */
  useLayoutEffect(() => {
    const el = cardRef.current
    if (!el) return
    const bind = (value: MotionValue<number>, prop: string): (() => void) => {
      const write = (): void => el.style.setProperty(prop, `${value.get()}px`)
      write()
      return value.on('change', write)
    }
    const releases = [
      bind(glideX, 'left'),
      bind(glideY, 'top'),
      bind(glideW, 'width'),
      bind(glideH, 'height')
    ]
    return () => {
      for (const release of releases) release()
    }
  }, [rect, glideX, glideY, glideW, glideH])

  useLayoutEffect(() => {
    if (!rect) return
    cardRef.current?.style.setProperty('--pin-w', `${rect.width}px`)
    cardRef.current?.style.setProperty('--pin-h', `${rect.height}px`)
    const isCanvasResize =
      !!canvas &&
      lastCanvas.current.width > 0 &&
      lastCanvas.current.height > 0 &&
      (Math.abs(canvas.width - lastCanvas.current.width) > 0.5 ||
        Math.abs(canvas.height - lastCanvas.current.height) > 0.5)

    if (canvas) {
      lastCanvas.current = { width: canvas.width, height: canvas.height }
    }

    const previous = lastRect.current
    lastRect.current = { x: rect.x, y: rect.y }
    // While `isPlacing` is true the pane is still spawning. During window resizing
    // (canvas dimension shifts), jump immediately so panes follow the window edge
    // with zero spring lag. Crisp deceleration is used for rail/focus transitions.
    const far =
      !previous ||
      pane.isPlacing ||
      isCanvasResize ||
      Math.abs(rect.x - previous.x) > 2000 ||
      Math.abs(rect.y - previous.y) > 2000
    if (far) {
      glideX.jump(rect.x)
      glideY.jump(rect.y)
      glideW.jump(rect.width)
      glideH.jump(rect.height)
      return
    }
    const controlsX = animate(glideX, rect.x, glideSpring)
    const controlsY = animate(glideY, rect.y, glideSpring)
    const controlsW = animate(glideW, rect.width, glideSpring)
    const controlsH = animate(glideH, rect.height, glideSpring)
    void Promise.all([controlsX.finished, controlsY.finished, controlsW.finished, controlsH.finished]).catch(
      () => undefined
    )
    return () => {
      controlsX.stop()
      controlsY.stop()
      controlsW.stop()
      controlsH.stop()
    }
  }, [rect, canvas, glideX, glideY, glideW, glideH, glideSpring])

  // Content fades up behind the shell rather than with it: the glass arrives
  // first, then the material inside it. A duration, not a spring — a springy fade
  // reads as a flicker.
  const contentFade = reduced ? { duration: 0.001 } : { ...PANE_CONTENT, delay: spawnDelay + 0.06 }

  const isFocused = focusedPaneUid === pane.uid

  const onHeaderPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return
      // Interactive controls in the header must not arm a drag.
      const target = event.target as HTMLElement
      if (target.closest('button, input, select, textarea, a, [role="slider"], .pane-menu')) return
      if (!rect) return
      /*
       * Grabbing is a grid gesture, so focus mode refuses it: the focused
       * layout is a deliberate arrangement, and silently rebuilding it
       * mid-grab would be the exact surprise this feature shipped with. The
       * header's expand button ("Restore the grid") is the way back.
       */
      const now = useStore.getState()
      if (now.focusedPaneUid) return

      const workspaceUids = now.paneOrder.filter(
        (uid) => now.panes[uid]?.workspaceUid === pane.workspaceUid
      )
      const splitRatio = pane.workspaceUid ? now.splitRatios[pane.workspaceUid] : undefined
      const slotRects =
        now.canvas.width > 0 && now.canvas.height > 0 && workspaceUids.length > 0
          ? computeLayout({
              width: now.canvas.width,
              height: now.canvas.height,
              paneCount: workspaceUids.length,
              focusedUid: null,
              splitRatio,
              gridPadding: now.settings.gridPadding,
              gridGap: now.settings.gridGap,
              titleBarVisible: now.canvas.titleBarVisible,
              aiBarVisible: now.canvas.aiBarVisible,
              aiBarHeight: now.canvas.aiBarHeight,
              leftReserved: now.railInset
            })
          : workspaceUids
              .map((uid) => now.panes[uid]?.rect)
              .filter((r): r is NonNullable<typeof r> => !!r)

      const parent = cardRef.current?.offsetParent as HTMLElement | null
      const origin = parent ? parent.getBoundingClientRect() : { left: 0, top: 0 }

      dragState.current = {
        pressX: event.clientX,
        pressY: event.clientY,
        startX: glideX.get(),
        startY: glideY.get(),
        startW: glideW.get() || rect.width,
        startH: glideH.get() || rect.height,
        originLeft: origin.left,
        originTop: origin.top,
        slotRects,
        targetIndex: index,
        lastInside: true,
        engaged: false
      }
      // Capture on the header so the release is always seen, even if the
      // pointer leaves the window mid-drag.
      event.currentTarget.setPointerCapture(event.pointerId)
    },
    [glideH, glideW, glideX, glideY, index, pane.workspaceUid, rect]
  )

  const onHeaderPointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const state = dragState.current
      if (!state) return

      const dx = event.clientX - state.pressX
      const dy = event.clientY - state.pressY

      /*
       * A press only *arms* the drag; 4px of travel is what crosses the
       * threshold between a header click — which should focus the pane — and
       * a drag. Engagement happens here, on the crossing.
       */
      if (!state.engaged) {
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return
        state.engaged = true
        glideX.jump(state.startX)
        glideY.jump(state.startY)
        dragLift.set(1.015)
        setDragging(true)
        patchPane(pane.uid, { isDragging: true })
      }

      // 1:1 hardware-locked cursor tracking via GPU transform; nothing here
      // re-renders the pane tree.
      dragX.set(dx)
      dragY.set(dy)

      /*
       * Direct live slot swap against the stationary slot rectangles captured
       * at pointer-down. Using a card-centered directional probe (blended with
       * the grab point) means dragging left-to-right triggers just as early as
       * right-to-left even when grabbing the far-left nickname on the header.
       */
      const cursorPoint = {
        x: event.clientX - state.originLeft,
        y: event.clientY - state.originTop
      }
      const pressPoint = {
        x: state.pressX - state.originLeft,
        y: state.pressY - state.originTop
      }
      const centerStart = {
        x: state.startX + state.startW / 2,
        y: state.startY + state.startH / 2
      }
      const probe = {
        x: centerStart.x * 0.7 + pressPoint.x * 0.3 + dx * 1.35,
        y: centerStart.y * 0.7 + pressPoint.y * 0.3 + dy * 1.35
      }
      const now = useStore.getState()
      const inside = isInsideDropRegion(cursorPoint, now.canvas)
      // A release outside the canvas cancels, so the last verdict is saved
      // for the drop rather than recomputed there.
      state.lastInside = inside
      if (inside && state.slotRects.length > 0) {
        const hit = indexFromPoint(probe, state.slotRects, now.canvas)
        if (hit >= 0 && hit < state.slotRects.length) {
          state.targetIndex = hit
        }
      }
      // Publish only on change — a store write per move would churn the tree.
      if (now.dropTargetIndex !== state.targetIndex) now.setDropTargetIndex(state.targetIndex)
    },
    [dragLift, dragX, dragY, glideX, glideY, pane.uid, patchPane]
  )

  const endDrag = useCallback(() => {
    const state = dragState.current
    dragState.current = null
    setDropTargetIndex(null)
    // Not engaged: the pointer never crossed the threshold, so this was a
    // header click; the click's own handler (focus the pane) runs after.
    if (!state || !state.engaged) return

    // Transfer the live pointer offset directly into `glideX`/`glideY` before
    // zeroing `dragX`/`dragY` so the card glides into its slot from the exact
    // cursor release point with zero snap-back or frame discontinuity.
    const visualX = glideX.get() + dragX.get()
    const visualY = glideY.get() + dragY.get()
    glideX.jump(visualX)
    glideY.jump(visualY)
    lastRect.current = { x: visualX, y: visualY }
    dragX.jump(0)
    dragY.jump(0)
    dragLift.set(1)

    patchPane(pane.uid, { isDragging: false })
    setDragging(false)

    /*
     * Drop means move by identity, never by index.
     *
     * `state.targetIndex` is a slot in the workspace's own canvas order; the
     * store reorders the *global* `paneOrder` list. Translating both endpoints
     * through the workspace list's uids is what keeps a drop correct with
     * panes in more than one workspace — the same translation the keyboard
     * move already does, and the reason the old index-based call corrupted the
     * order the moment a second workspace had a pane.
     */
    let didReorder = false
    if (state.lastInside && state.targetIndex !== index) {
      const now = useStore.getState()
      const workspaceUids = now.paneOrder.filter(
        (uid) => now.panes[uid]?.workspaceUid === pane.workspaceUid
      )
      const toUid = workspaceUids[state.targetIndex]
      if (toUid) {
        didReorder = true
        const targetSlot = state.slotRects[state.targetIndex]
        now.reorderPanes(now.paneOrder.indexOf(pane.uid), now.paneOrder.indexOf(toUid))
        if (targetSlot) {
          // Commit the target rect in the same synchronous pass so
          // `useLayoutEffect([rect])` animates once without being restarted a
          // frame later by `usePaneLayout`.
          now.setPaneRect(pane.uid, targetSlot)
        }
        // Re-read the store after the reorder: the snapshot above still holds
        // the pre-reorder `paneOrder`, and saving that would overwrite the
        // drag with the old arrangement. The post-reorder state is the payload.
        const saved = useStore.getState()
        // Persist immediately, in canvas order: the snapshot's array order is
        // what a load replays (`OrderIndex`), so a restart cannot resurrect the
        // pre-drag arrangement — and sending dict insertion order would.
        void window.pano.workspaces.save({
          workspaces: saved.workspaces,
          panes: saved.paneOrder.map((uid) => saved.panes[uid]).filter((p) => !!p)
        })
      }
    }

    if (!didReorder && rect) {
      lastRect.current = { x: rect.x, y: rect.y }
      void animate(glideX, rect.x, glideSpring)
      void animate(glideY, rect.y, glideSpring)
      void animate(glideW, rect.width, glideSpring)
      void animate(glideH, rect.height, glideSpring)
    }
  }, [
    dragLift,
    dragX,
    dragY,
    glideH,
    glideSpring,
    glideW,
    glideX,
    glideY,
    index,
    pane.uid,
    pane.workspaceUid,
    patchPane,
    rect,
    setDropTargetIndex
  ])

  useEffect(() => {
    if (!dragging) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      // Cancel, not drop: no reorder, indicator gone, the card glides back.
      dragState.current = null
      const visualX = glideX.get() + dragX.get()
      const visualY = glideY.get() + dragY.get()
      glideX.jump(visualX)
      glideY.jump(visualY)
      dragX.jump(0)
      dragY.jump(0)
      dragLift.set(1)
      setDragging(false)
      patchPane(pane.uid, { isDragging: false })
      setDropTargetIndex(null)
      if (rect) {
        lastRect.current = { x: rect.x, y: rect.y }
        void animate(glideX, rect.x, glideSpring)
        void animate(glideY, rect.y, glideSpring)
      }
    }
    const onBlur = (): void => endDrag()
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', onBlur)
    }
  }, [
    dragging,
    dragLift,
    dragX,
    dragY,
    endDrag,
    glideSpring,
    glideX,
    glideY,
    pane.uid,
    patchPane,
    rect,
    setDropTargetIndex
  ])

  if (!rect) return null

  /*
   * The header dot is the pane's activity lamp:
   *   working — terminal output is streaming, or a browser page is loading
   *   error   — the shell exited non-zero, or the page failed to load
   *   idle    — faint and calm, so a wall of panes stays quiet
   * The old dot was hard-coded lit for browsers, which claimed "running" for a
   * pane whose page had failed and said nothing at all for a busy one.
   */
  const failed =
    pane.kind === 'Terminal'
      ? !pane.isRunning && pane.exitCode !== null && pane.exitCode !== 0
      : Boolean(pane.error)
  const working = pane.kind === 'Terminal' ? paneBusy : pane.loading
  const dotState = failed ? ' is-error' : working ? ' is-working' : ''
  /*
   * A browser with no page open reads as "Browser", not as nothing.
   *
   * `pane.title` is empty until the user navigates somewhere real, and a header
   * that goes blank the moment a pane opens looks broken. Once a page *is* open the
   * real page title replaces it, which is the whole point of showing it.
   */
  const program =
    pane.kind === 'Terminal'
      ? (pane.foregroundProcessName || pane.startupCommand
          ? getToolFormalName(
              pane.foregroundProcessName,
              pane.startupCommand,
              pane.title
            )
          : '')
      : pane.title || 'Browser'
  const exitLabel =
    pane.kind === 'Terminal' && !pane.isRunning && pane.exitCode !== null
      ? `exited ${pane.exitCode}`
      : ''


return (
    <>
      <motion.div
      ref={cardRef}
      className={`pane-card${pane.kind === 'Terminal' ? ' is-pinned' : ''}${active ? ' is-active' : ''}${isFocused ? ' is-focused' : ''}${dragging ? ' is-dragging' : ''}`}
      /*
       * A pane is a landmark with a name.
       *
       * The card used to be an anonymous `div`, so a screen reader announced a
       * window full of unlabeled groups — the pane nickname, which is the only
       * handle the agent and the Spotlight have on it, was never spoken. `region`
       * with `aria-label` makes it navigable by landmark and names it. The
       * description carries the reorder shortcut, because that is the one
       * interaction a keyboard user cannot discover from the pane itself.
       */
      role="region"
      aria-label={
        pane.kind === 'Terminal'
          ? `${pane.nickname || pane.title}, terminal${pane.foregroundProcessName ? ` running ${pane.foregroundProcessName}` : ''}`
          : // A start page has a real URL but no page behind it, so naming the URL
            // would announce `pano://<uid>` — per-pane plumbing, not a place.
            `${pane.nickname || pane.title}, browser${pane.title ? ` showing ${pane.title}` : ''}`
      }
      aria-description="Press Control+Shift plus an arrow key to move this pane within the workspace."
      aria-current={active ? 'true' : undefined}
      initial={spawned ? { opacity: 0 } : false}
      animate={{ opacity: visible ? 1 : 0 }}
      exit={{ opacity: 0, transition: PANE_EXIT }}
      transition={spawned && !reduced ? { ...PANE_FADE, delay: spawnDelay } : transition}
      style={{
        x: dragX,
        y: dragY,
        scale: cardScale,
        zIndex: dragging ? 100 : active ? 2 : 1,
        pointerEvents: visible ? 'auto' : 'none',
        // Per-kind identity accent, threaded from the card down to the header
        // edge, the header glyph and the focus ring. One property, so a new
        // kind only needs a token, not a new selector.
        ['--pane-accent' as string]:
          pane.kind === 'Terminal'
            ? getToolBrand(pane.foregroundProcessName || pane.startupCommand || pane.nickname || pane.title, pane.startupCommand).accentColor || KIND_ACCENT[pane.kind]
            : KIND_ACCENT[pane.kind]
      }}
      onPointerDown={() => setActivePane(pane.uid)}
    >
      <motion.div
        className="pane-header"
        initial={spawned ? { opacity: 0, y: -5 } : false}
        animate={{ opacity: 1, y: 0 }}
        transition={contentFade}
        onPointerDown={onHeaderPointerDown}
        onPointerMove={onHeaderPointerMove}
        onPointerUp={endDrag}
        // A cancelled pointer (pen palm rejection, right-click mid-drag, alt-tab
        // tearing the capture away) is an end, not a stuck drag.
        onPointerCancel={endDrag}
        onLostPointerCapture={() => {
          if (dragging) endDrag()
        }}
        // Drag must win: `onHeaderPointerDown` starts a drag, and focusing the
        // terminal mid-drag would fight it. A plain click is the only case that
        // should move the caret. Double-clicking toggles focus mode.
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('.pane-menu, .pane-header-actions')) return
          paneFocusHandlers.get(pane.uid)?.()
        }}
        onDoubleClick={(e) => {
          // Ignore double clicks on action buttons or overflow menu
          if ((e.target as HTMLElement).closest('.pane-header-actions, .pane-menu')) return
          toggleFocus(pane.uid)
        }}
      >
        <span className="pane-header-icon" aria-hidden>
          {pane.kind === 'Terminal' ? (
            <ToolIcon
              name={pane.foregroundProcessName || pane.startupCommand || pane.nickname || pane.title}
              command={pane.startupCommand}
              size={13}
            />
          ) : (
            <Globe size={13} strokeWidth={1.75} />
          )}
        </span>
        <span className="pane-nickname">{pane.nickname || pane.title}</span>
        <span className="pane-program" title={pane.kind === 'Terminal' ? pane.workingDirectory : pane.url}>
          {exitLabel || program || ''}
        </span>
<span className="pane-header-actions">
          {pane.kind === 'Terminal' && (
            <button
              className="pane-action"
              title={copyWithFormatting ? 'Copy with colours' : 'Copy'}
              aria-label="Copy the selection"
              onClick={() => paneCopyHandlers.get(pane.uid)?.(copyWithFormatting)}
            >
              <Copy size={13} strokeWidth={1.75} />
            </button>
          )}
          <button
            className={`pane-action pane-menu-trigger${menuOpen ? ' is-open' : ''}`}
            title="Pane options"
            aria-label="Pane options"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={(e) => {
              e.stopPropagation()
              setMenuOpen((o) => !o)
            }}
          >
            <MoreHorizontal size={13} strokeWidth={1.75} />
          </button>
          <button
            className="pane-action"
            title={isFocused ? 'Restore the grid' : 'Expand this pane'}
            aria-label={isFocused ? 'Restore the grid' : 'Expand this pane'}
            onClick={() => toggleFocus(pane.uid)}
          >
            {isFocused ? <Shrink size={13} strokeWidth={1.75} /> : <Expand size={13} strokeWidth={1.75} />}
          </button>
          <button
            className="pane-action"
            title="Close pane"
            aria-label={`Close ${pane.nickname || pane.title}`}
            onClick={() => {
              // The local removal is what the UI reacts to; the invoke is what
              // makes it real: `host.removePane` disposes the PTY/guest, hands
              // the nickname back and persists the deletion. Without the call
              // the pane lived on in main — and the next snapshot or reload
              // resurrected it in the canvas, in whatever state it was closed.
              removePane(pane.uid)
              void window.pano.panes.remove(pane.uid)
            }}
          >
            <X size={12} strokeWidth={1.75} />
          </button>
        </span>
        {menuOpen && (
          <div
            ref={menuRef}
            className="pane-menu"
            role="menu"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              role="menuitem"
              className="pane-menu-item"
              onClick={() => {
                setMenuOpen(false)
                const payload =
                  pane.kind === 'Terminal'
                    ? { kind: 'Terminal' as const, shellPreference: pane.shellName || null, toolName: null }
                    : { kind: 'Browser' as const, url: pane.url || null }
                void window.pano.panes.add(payload).then((created) => {
                  if (created) useStore.getState().addPane(created)
                })
              }}
            >
              <Copy size={13} strokeWidth={1.75} />
              <span>Duplicate pane</span>
            </button>
            {(pane.kind === 'Terminal' ? pane.workingDirectory : pane.url) && (
              <button
                type="button"
                role="menuitem"
                className="pane-menu-item"
                onClick={() => {
                  setMenuOpen(false)
                  const value = pane.kind === 'Terminal' ? pane.workingDirectory : pane.url
                  if (!value) return
                  void window.pano.shell.writeClipboard(value)
                  useStore.getState().pushToast('info', pane.kind === 'Terminal' ? 'Working directory copied' : 'URL copied')
                }}
              >
                <Globe size={13} strokeWidth={1.75} />
                <span>{pane.kind === 'Terminal' ? 'Copy path' : 'Copy URL'}</span>
              </button>
            )}
            {pane.kind === 'Terminal' && (
              <button
                type="button"
                role="menuitem"
                className="pane-menu-item"
                onClick={() => {
                  setMenuOpen(false)
                  paneRestartHandlers.get(pane.uid)?.()
                }}
              >
                <RotateCw size={13} strokeWidth={1.75} />
                <span>Restart shell</span>
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className="pane-menu-item"
              onClick={() => {
                setMenuOpen(false)
                toggleFocus(pane.uid)
              }}
            >
              {isFocused ? <Shrink size={13} strokeWidth={1.75} /> : <Expand size={13} strokeWidth={1.75} />}
              <span>{isFocused ? 'Restore grid' : 'Expand pane'}</span>
            </button>
            <div className="pane-menu-divider" />
            <button
              type="button"
              role="menuitem"
              className="pane-menu-item is-danger"
              onClick={() => {
                setMenuOpen(false)
                removePane(pane.uid)
                void window.pano.panes.remove(pane.uid)
              }}
            >
              <X size={13} strokeWidth={1.75} />
              <span>Close pane</span>
            </button>
          </div>
        )}
<span className={`pane-dot${dotState}`} aria-hidden />
      </motion.div>

      <motion.div
        className="pane-content"
        initial={spawned ? { opacity: 0, scale: 0.988 } : false}
        animate={{ opacity: 1, scale: 1 }}
        transition={contentFade}
      >
        {pane.kind === 'Terminal' ? (
          <TerminalPane pane={pane} visible={visible} />
        ) : (
          <BrowserPane pane={pane} />
        )}
        {pane.kind === 'Terminal' && (
          <TerminalSearchBar paneUid={pane.uid} getController={getPaneSearch} />
        )}
      </motion.div>

      {/*
        The bloom. A short bright ring that expands past the pane's edge and dies,
        so a spawning pane reads as lighting up rather than simply appearing. It
        carries the whole "expensive" impression in one 660 ms element.
      */}
      {spawned && (
        <motion.span
          className="pane-bloom"
          aria-hidden
          initial={{ opacity: 0.85, scale: 1 }}
          animate={{ opacity: 0, scale: 1.05 }}
          transition={reduced ? { duration: 0.001 } : { ...PANE_BLOOM, delay: spawnDelay }}
        />
      )}

      <span className="pane-sheen" aria-hidden />
      <span className="pane-grain" aria-hidden />
    </motion.div>
    </>
  )
})
