/**
 * The workspace rail: a left-edge sidebar, opened from the agent capsule.
 *
 * This is deliberately *not* the Ctrl+Tab carousel. They answer different
 * questions and merging them made both worse:
 *
 *   - The carousel (Ctrl+Tab) is a transient, centred, keyboard-driven preview.
 *     You hold a key, glance at neighbours, and either commit or abandon it. It
 *     never edits anything, and it disappears the moment you let go.
 *   - The rail (this) is a persistent, click-driven switcher. It docks to the
 *     window's left edge, it survives as long as you want it, and it carries the
 *     destructive actions — add and remove a workspace. A user who wants to
 *     delete a workspace should never have to hold a modifier to find the button.
 *
 * Anchoring it to the left edge rather than popping it over the capsule button
 * is what makes it usable: the capsule sits at the bottom centre, so a popover
 * there has to fight the agent log for the same corner and covers the prompt
 * while you type. Docked left, it leaves the capsule alone and reads as part of
 * the window's furniture.
 *
 * Rows keep a permanently reserved accent slot so selecting a workspace never
 * shifts the text — that jitter was inherited from the Avalonia build.
 *
 * Removal is a two-step confirm, but a *clicked* one: the first click arms, and
 * nothing hover-adjacent arms anything — the chip used to be invisible yet
 * hoverable, so sweeping the cursor across the row silently armed the danger
 * state on the way past. The confirm is now the row itself transforming.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion, Reorder } from 'motion/react'
import type { Transition } from 'motion/react'
import {
  ArrowLeftRight,
  Box,
  Check,
  Edit2,
  ExternalLink,
  Folder,
  FolderPlus,
  Globe,
  MoreHorizontal,
  Pin,
  Server,
  Terminal,
  Trash2,
  X,
  XCircle
} from 'lucide-react'
import { useStore } from '@renderer/state/store'
import { EASE, LAYOUT_SPRING, ROW, STAGGER, useMotionEnabled } from '@renderer/motion/springs'
import type { WorkspaceRecord } from '@shared/types'

/** How long an unconfirmed remove stays armed before it disarms itself. */
const CONFIRM_MS = 6000

/** Width of the floating card. Must match `.ws-rail` so the entry offset clears it. */
const RAIL_W = 250

/**
 * Deterministic hue per workspace, for the row monograms — stable across
 * sessions (it hashes the uid), and constrained to the palette's aurora band
 * (teal → violet) so identity colours stay inside the design language instead
 * of fighting it.
 */
function hueFor(uid: string): number {
  let hash = 0
  for (let i = 0; i < uid.length; i++) hash = (hash * 31 + uid.charCodeAt(i)) | 0
  return 170 + (Math.abs(hash) % 121)
}

export function WorkspaceRail(): JSX.Element | null {
  const workspaces = useStore((s) => s.workspaces)
  const selectedWorkspaceUid = useStore((s) => s.selectedWorkspaceUid)
  const selectWorkspace = useStore((s) => s.selectWorkspace)
  const setFlyout = useStore((s) => s.setFlyout)
  const pushToast = useStore((s) => s.pushToast)
  const paneMetaKey = useStore((s) =>
    s.paneOrder
      .map((uid) => {
        const p = s.panes[uid]
        return p ? `${uid}:${p.workspaceUid ?? ''}:${p.kind}:${p.nickname}:${p.title}:${p.shellName}:${p.url}` : ''
      })
      .join('\n')
  )
  const pinned = useStore((s) => s.settings.railPinned)
  const remoteServers = useStore((s) => s.settings.remoteServers)
  const forwards = useStore((s) => s.forwards)
  const motionEnabled = useMotionEnabled(useStore((s) => s.settings.reduceMotion))
  const [addMenu, setAddMenu] = useState(false)

  /* The add-menu is a small popover: click-away and Escape (capture) close it. */
  useEffect(() => {
    if (!addMenu) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setAddMenu(false)
    }
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as HTMLElement | null
      if (target?.closest('.ws-add-menu') || target?.closest('.ws-rail-add')) return
      setAddMenu(false)
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [addMenu])

  /** The server a remote workspace is bound to, when it still exists. */
  const serverFor = useCallback(
    (ws: WorkspaceRecord) => remoteServers.find((s) => s.id === ws.serverId),
    [remoteServers]
  )

  /** `user@host:path` / `wsl:distro:path` — the remote row's tooltip target. */
  const remoteTarget = useCallback(
    (ws: WorkspaceRecord): string => {
      const server = serverFor(ws)
      if (!server) return ws.path
      if (server.kind === 'Wsl') return `wsl:${server.distro}:${ws.path}`
      const user = server.username ? `${server.username}@` : ''
      return `${user}${server.host || server.sshConfigAlias}:${ws.path}`
    },
    [serverFor]
  )

  const openBrowserAt = useCallback(async (port: number): Promise<void> => {
    const pane = await window.pano.panes.add({
      kind: 'Browser',
      url: `http://localhost:${port}`
    })
    if (pane) useStore.getState().addPane(pane)
  }, [])
  /*
   * The entrance slide.
   *
   * Deliberately declarative (initial/animate/exit) rather than a style-bound
   * motion value: those have silently failed to land on elements in this shell
   * before, which parks the card at rest from the first frame — a pop on open
   * and close instead of a slide.
   */
  const RAIL_OFF = -(RAIL_W + 24)
  // The rail's slide uses LAYOUT_SPRING — the same spring the panes use when
  // their rects change. Both start at the same instant (railInset is published
  // in the effect below), so the rail sweeps in exactly as the panes shift
  // right. Two different springs would arrive at different times and read as
  // a snap regardless of how smooth each one is individually.
  //
  // Deliberately not gated on `motionEnabled` (which respects OS reduced
  // motion): the panes glide with `LAYOUT_SPRING` regardless (PaneFrame falls
  // back to `REDUCED_GLIDE`, still a spring), and if the rail snapped to
  // instant while the panes glided, the mismatch would read as a pop. A spring
  // is already smooth enough for reduced-motion users.
  const railSlide: Transition = LAYOUT_SPRING

  /*
   * The remove-confirm lifecycle.
   *
   * `confirmingUid` is the row asked to confirm. One row confirms at a time;
   * Escape cancels (the fastest undo for the keyboard-inclined); a 6s timer
   * self-disarms so an unconfirmed strip cannot sit there forever; switching
   * workspaces cancels (the claim does not travel). Pointer state does none of
   * this — arming is a click's own consequence.
   */
  const [confirmingUid, setConfirmingUid] = useState<string | null>(null)
  useEffect(() => {
    if (!confirmingUid) return
    const timer = window.setTimeout(() => setConfirmingUid(null), CONFIRM_MS)
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setConfirmingUid(null)
    }
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as HTMLElement | null
      if (target?.closest('.ws-confirm-inline')) return
      setConfirmingUid(null)
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [confirmingUid])
  const [editingUid, setEditingUid] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const renameInputRef = useRef<HTMLInputElement | null>(null)
  const [menuTarget, setMenuTarget] = useState<{ uid: string; x: number; y: number } | null>(null)

  useEffect(() => {
    if (editingUid && renameInputRef.current) {
      renameInputRef.current.focus()
      renameInputRef.current.select()
    }
  }, [editingUid])

  useEffect(() => {
    if (!menuTarget) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setMenuTarget(null)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [menuTarget])

  const commitRename = async (uid: string, newName: string): Promise<void> => {
    setEditingUid(null)
    const trimmed = newName.trim()
    if (!trimmed) return
    const currentWs = workspaces.find((w) => w.uid === uid)
    if (!currentWs || currentWs.name === trimmed) return

    const nextWorkspaces = workspaces.map((w) => (w.uid === uid ? { ...w, name: trimmed } : w))
    useStore.getState().setWorkspaces(nextWorkspaces)
    await window.pano.workspaces.save({
      workspaces: nextWorkspaces,
      panes: Object.values(useStore.getState().panes)
    })
    pushToast('info', `Renamed workspace to "${trimmed}"`)
  }

  const [draggingUid, setDraggingUid] = useState<string | null>(null)

  const handleReorder = useCallback((nextWorkspaces: WorkspaceRecord[]): void => {
    useStore.getState().setWorkspaces(nextWorkspaces)
  }, [])

  const handleDragEnd = useCallback(async (): Promise<void> => {
    setDraggingUid(null)
    const currentWorkspaces = useStore.getState().workspaces
    await window.pano.workspaces.save({
      workspaces: currentWorkspaces,
      panes: Object.values(useStore.getState().panes)
    })
  }, [])
  /*
   * Hover is React state, not `:hover`.
   *
   * A Chromium `:hover` survives DOM churn under a stationary pointer — the row
   * kept its hover wash after the pointer had left, which is the bug this
   * replaces. Pointer events are explicit: enter/leave per row, and a
   * container-level leave as the belt to that braces.
   */
  const [hoveredUid, setHoveredUid] = useState<string | null>(null)
  const close = useCallback((): void => {
    setFlyout(null)
  }, [setFlyout])

  /*
   * Pinned means docked: the rail stays, and the canvas reserves a band for it.
   * The rail measures its own right edge and publishes it — the canvas owns no
   * opinion about how wide the rail is, because only the rail knows.
   *
   * Measured with `offsetLeft`/`offsetWidth`, never `getBoundingClientRect()`.
   * The rect folds in the entrance transform: the rail slides in from
   * `x: -304`, the effect runs mid-slide, and its "right edge" measured a
   * couple of pixels — so the band rounded to 0 and the docked rail overlapped
   * the panes like a flyout, forever (a ResizeObserver never fires again,
   * because a transform is not a resize). Offset geometry is the layout box,
   * transform-free, so the number is right the first time.
   */
  const asideRef = useRef<HTMLElement | null>(null)
  const railHidden = useStore((s) => s.railHidden)
  useEffect(() => {
    const node = asideRef.current
    if (!pinned || railHidden || !node) {
      /*
       * Release the band the moment the rail is hidden, not when the exit
       * animation finishes. AnimatePresence keeps this component mounted until
       * the slide completes, so an unmount-time release made the panes wait
       * for the rail to leave before filling the canvas. Releasing here means
       * the panes expand *while* the rail slides out — both on `LAYOUT_SPRING`,
       * so they arrive together.
       */
      useStore.getState().setRailInset(0)
      return
    }
    const measure = (): void => {
      // Layout box + the grid gap, so panes keep breathing room off the band.
      useStore.getState().setRailInset(node.offsetLeft + node.offsetWidth + 8)
    }
    // Publish immediately: `railInset` and the rail's own slide start at the
    // same instant, and both ride `LAYOUT_SPRING`, so the panes shift right
    // exactly as the rail sweeps in. Delaying the inset (to "wait for the
    // animation") sequences the two motions and reads as a snap.
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => {
      observer.disconnect()
      useStore.getState().setRailInset(0)
    }
  }, [pinned, railHidden])

  const togglePinned = useCallback((): void => {
    const state = useStore.getState()
    const next = !state.settings.railPinned
    state.setSettings({ railPinned: next })
    void window.pano.settings.patch({ railPinned: next })
    /*
     * Clear the flyout both ways.
     *
     * The rail renders while pinned *or* while its flyout is open (see App.tsx),
     * so leaving the flyout set strands it on screen after unpinning — the pin
     * flips, the band comes back, and the rail just floats there over the
     * panes, which reads as "the toggle did nothing". Pinning with it set also
     * leaves the capsule's workspace chip highlighted for a popover that is no
     * longer a popover. Docking and undocking are the rail's own states; the
     * flyout token belongs to the floating switcher only.
     */
    state.setFlyout(null)
  }, [])

  /*
   * A one-shot bloom when the rail docks or undocks, so the pin gesture has a
   * visible consequence on the rail itself — not just on the canvas, where the
   * panes now glide out of its way. Skipped on first mount: opening the rail is
   * not a pin event.
   */
  const [settling, setSettling] = useState(false)
  const settledOnce = useRef(false)
  useEffect(() => {
    if (!settledOnce.current) {
      settledOnce.current = true
      return
    }
    setSettling(true)
    const timer = window.setTimeout(() => setSettling(false), 850)
    return () => window.clearTimeout(timer)
  }, [pinned])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      // Escape closes the floating switcher; a pinned rail is furniture, not a
      // popup, and dismissing it is the pin button's job.
      if (event.key === 'Escape' && !useStore.getState().settings.railPinned) close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [close])

  /*
   * A pane count per workspace. It is the one thing the rail can tell you that
   * the workspace name cannot, and it is the question people actually have when
   * they open a switcher: "which one has the thing I was working in?".
   *
   * Counted from the pane records rather than a separate lookup so the number can
   * never disagree with what the canvas is showing. Panes with no `workspaceUid`
   * have not been stamped by a save yet and belong to no workspace, so they are
   * skipped — the same rule `selectAllPanes` uses.
   */
  const counts = useMemo(() => {
    void paneMetaKey
    const { panes, paneOrder } = useStore.getState()
    const tally = new Map<string, number>()
    for (const uid of paneOrder) {
      const pane = panes[uid]
      if (!pane?.workspaceUid) continue
      tally.set(pane.workspaceUid, (tally.get(pane.workspaceUid) ?? 0) + 1)
    }
    return tally
  }, [paneMetaKey])

  /*
   * A one-line live preview per workspace: the frontmost pane's own name — a
   * terminal nickname, a browser page title. A switcher row that says what the
   * workspace is *doing* answers the question people actually open it with
   * ("which one has the thing I was working in?") better than a folder path,
   * which moves to the tooltip. Workspaces with no panes keep the path.
   */
  const previews = useMemo(() => {
    void paneMetaKey
    const { panes, paneOrder } = useStore.getState()
    const first = new Map<string, { label: string; kind: string }>()
    for (const uid of paneOrder) {
      const pane = panes[uid]
      if (!pane?.workspaceUid || first.has(pane.workspaceUid)) continue
      const label =
        pane.kind === 'Browser'
          ? pane.title || pane.url || pane.nickname
          : pane.nickname || pane.title || pane.shellName
      first.set(pane.workspaceUid, { label: (label || '').trim(), kind: pane.kind })
    }
    return first
  }, [paneMetaKey])

  const addWorkspace = async (): Promise<void> => {
    const path = await window.pano.settings.pickFolder()
    if (!path) return
    await window.pano.workspaces.add(path)
    pushToast('success', `Added ${path}`)
  }

  /*
   * The confirm's affirmative. The row is already confirmed by the click that
   * got here; this is the destructive act itself, and it clears its own claim.
   *
   * The list reload is part of the contract: main re-points its own selection
   * when the selected workspace is the one being removed, and pushes no
   * `switch-workspace` for it, so the renderer must re-list + re-select here —
   * otherwise the canvas keeps rendering "panes of" a workspace that no longer
   * exists, which reads exactly like everything vanishing.
   */
  const remove = async (uid: string, name: string): Promise<void> => {
    await window.pano.workspaces.remove(uid)
    setConfirmingUid((current) => (current === uid ? null : current))
    const { workspaces } = await window.pano.workspaces.load()
    const store = useStore.getState()
    store.setWorkspaces(workspaces)
    if (!store.selectedWorkspaceUid || !workspaces.some((w: WorkspaceRecord) => w.uid === store.selectedWorkspaceUid)) {
      if (workspaces[0]) {
        store.selectWorkspace(workspaces[0].uid)
      } else {
        // Nothing left: the empty selection is the landing's own state. There
        // is no selection API for "none", so set it the way bootstrap does.
        useStore.setState({ selectedWorkspaceUid: '', pendingWorkspaceUid: null })
      }
    }
    pushToast('info', `Removed ${name}`)
  }

  const targetWs = useMemo(
    () => workspaces.find((w) => w.uid === menuTarget?.uid) ?? null,
    [workspaces, menuTarget]
  )
  const targetCount = targetWs ? (counts.get(targetWs.uid) ?? 0) : 0

  return (
    <>
      {/*
        Click-away target only, and only while floating. It is transparent rather
        than dimmed: the rail is a switcher, not a modal, and greying out the
        whole workspace behind it would read as "you must deal with this first".
        A pinned rail has nothing to click away from.
      */}
      {!pinned && (
        <motion.div
          className="ws-rail-scrim"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18, ease: EASE.out }}
          onClick={close}
          aria-hidden
        />
      )}

      <motion.aside
        ref={asideRef}
        className={`ws-rail${pinned ? ' is-pinned' : ''}${settling ? ' is-settling' : ''}`}
        role="dialog"
        aria-label="Workspaces"
        initial={{ x: RAIL_OFF }}
        animate={{ x: 0 }}
        exit={{ x: RAIL_OFF }}
        transition={railSlide}
        /*
         * The exit mirrors the entrance exactly: same distance, same spring.
         * It used to leave with a 24px nudge and a fade — a slide in, a shrug
         * out — so showing and hiding the rail did not read as the same
         * gesture. Whatever brings it in puts it away.
         *
         * Slide only, no fade: a glass card dissolving over the wallpaper
         * looked like a rendering artifact rather than a movement, and the
         * slide already carries the transition on its own.
         */
      >
        {/* Film grain. A large flat tint bands visibly on an 8-bit panel; a few
            percent of noise dissolves it, and it is what makes the surface read
            as a material rather than a coloured rectangle. Sits under the content
            (z-index 1) and over the tint. */}
        <span className="ws-rail-grain" aria-hidden />

        <header className="ws-rail-head">
          <span className="ws-rail-heading">
            <span className="ws-rail-title">Workspaces</span>
            <span className="ws-rail-count" aria-label={`${workspaces.length} workspaces`}>
              {workspaces.length}
            </span>
          </span>
          <div className="ws-rail-head-actions">
            <button
              className="icon-btn ws-rail-add"
              onClick={() => setAddMenu((v) => !v)}
              title="Add workspace"
              aria-label="Add workspace folder"
              aria-expanded={addMenu}
            >
              <FolderPlus size={15} strokeWidth={1.8} />
            </button>
            <AnimatePresence>
              {addMenu && (
                <motion.div
                  className="ws-context-menu ws-add-menu"
                  initial={{ opacity: 0, y: -4, scale: 0.97 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -4, scale: 0.97 }}
                  transition={motionEnabled ? { duration: 0.12, ease: EASE.out } : { duration: 0.001 }}
                  role="menu"
                  aria-label="Add workspace"
                >
                  <button
                    className="ws-menu-item"
                    role="menuitem"
                    onClick={() => {
                      setAddMenu(false)
                      void addWorkspace()
                    }}
                  >
                    <Folder size={13} strokeWidth={1.8} />
                    <span>Local folder…</span>
                  </button>
                  <button
                    className="ws-menu-item"
                    role="menuitem"
                    onClick={() => {
                      setAddMenu(false)
                      useStore.getState().openRemoteDialog({ step: 'pick' })
                    }}
                  >
                    <Server size={13} strokeWidth={1.8} />
                    <span>Remote folder (SSH)…</span>
                  </button>
                  <button
                    className="ws-menu-item"
                    role="menuitem"
                    onClick={() => {
                      setAddMenu(false)
                      useStore.getState().openRemoteDialog({ step: 'pick', focus: 'wsl' })
                    }}
                  >
                    <Box size={13} strokeWidth={1.8} />
                    <span>WSL folder…</span>
                  </button>
                  {remoteServers.length > 0 && <div className="ws-menu-divider" />}
                  {remoteServers.slice(0, 6).map((server) => (
                    <button
                      key={server.id}
                      className="ws-menu-item"
                      role="menuitem"
                      title={server.kind === 'Wsl' ? `WSL · ${server.distro}` : `${server.username ? `${server.username}@` : ''}${server.host || server.sshConfigAlias}`}
                      onClick={() => {
                        setAddMenu(false)
                        useStore.getState().openRemoteDialog({ step: 'browse', serverId: server.id })
                      }}
                    >
                      {server.kind === 'Wsl' ? (
                        <Box size={13} strokeWidth={1.8} />
                      ) : (
                        <Server size={13} strokeWidth={1.8} />
                      )}
                      <span className="ws-add-server-text">
                        <span>{server.name || server.host || server.distro}</span>
                        <span className="ws-add-server-sub">
                          {server.kind === 'Wsl'
                            ? `WSL · ${server.distro}`
                            : `${server.username ? `${server.username}@` : ''}${server.host || server.sshConfigAlias}`}
                        </span>
                      </span>
                    </button>
                  ))}
                </motion.div>
              )}
            </AnimatePresence>
            <button
              className={`icon-btn ws-rail-pin${pinned ? ' is-pinned' : ''}`}
              onClick={togglePinned}
              aria-pressed={pinned}
              title={pinned ? 'Unpin from canvas' : 'Pin to canvas'}
              aria-label={pinned ? 'Unpin the workspace rail from the canvas' : 'Pin the workspace rail to the canvas'}
            >
              <motion.span
                className="ws-rail-pin-glyph"
                initial={false}
                animate={{ rotate: pinned ? 0 : 32, scale: pinned ? 1 : 0.96 }}
                transition={motionEnabled ? { type: 'spring', stiffness: 560, damping: 20 } : { duration: 0.001 }}
                aria-hidden
              >
                <Pin
                  size={13}
                  strokeWidth={pinned ? 1.5 : 1.8}
                  fill={pinned ? 'currentColor' : 'none'}
                />
              </motion.span>
            </button>
            {!pinned && (
              <button className="icon-btn ws-rail-close" onClick={close} aria-label="Close the workspace rail">
                <X size={12} strokeWidth={1.75} />
              </button>
            )}
          </div>
        </header>
        <div className="ws-rail-scroll scroll-fade" onPointerLeave={() => setHoveredUid(null)}>
          <Reorder.Group
            as="ul"
            axis="y"
            values={workspaces}
            onReorder={handleReorder}
            className="ws-list"
            variants={STAGGER}
            initial="initial"
            animate="animate"
          >
            {workspaces.map((workspace) => {
              const isActive = workspace.uid === selectedWorkspaceUid
              const isHovered = hoveredUid === workspace.uid
              const isConfirming = confirmingUid === workspace.uid
              const isDragging = draggingUid === workspace.uid
              const isDraggable = workspaces.length > 1 && !isConfirming && editingUid !== workspace.uid
              const count = counts.get(workspace.uid) ?? 0
              const preview = previews.get(workspace.uid)
              const isRemote = workspace.kind === 'Ssh' || workspace.kind === 'Wsl'
              const wsForwards = isRemote ? forwards.filter((f) => f.workspaceUid === workspace.uid) : []
              const tip = preview?.label
                ? `${workspace.name} — ${preview.label}`
                : isRemote
                  ? remoteTarget(workspace)
                  : workspace.path
              const icon =
                preview?.kind === 'Browser' ? (
                  <Globe size={11} strokeWidth={2.2} />
                ) : preview?.kind === 'Terminal' ? (
                  <Terminal size={11} strokeWidth={2.2} />
                ) : (
                  <Folder size={11} strokeWidth={2.2} />
                )

              return (
                <Reorder.Item
                  as="li"
                  key={workspace.uid}
                  value={workspace}
                  variants={ROW}
                  dragListener={isDraggable}
                  className={`ws-row${isHovered ? ' is-hovered' : ''}${isActive ? ' is-active' : ''}${isConfirming ? ' is-confirming' : ''}${isDragging ? ' is-dragging' : ''}${isDraggable ? ' is-draggable' : ''}`}
                  onDragStart={() => setDraggingUid(workspace.uid)}
                  onDragEnd={handleDragEnd}
                  whileDrag={{
                    scale: 1.02,
                    zIndex: 50
                  }}
                  onPointerEnter={() => setHoveredUid(workspace.uid)}
                  onPointerLeave={() => setHoveredUid((current) => (current === workspace.uid ? null : current))}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    setMenuTarget({ uid: workspace.uid, x: e.clientX, y: e.clientY })
                  }}
                >
                  <span className="ws-slot" aria-hidden>
                    <AnimatePresence initial={false}>
                      {(isActive || isConfirming) && (
                        <motion.span
                          className={`ws-slot-fill${isConfirming ? ' is-danger' : ''}`}
                          initial={{ scaleY: 0, opacity: 0 }}
                          animate={{ scaleY: 1, opacity: 1 }}
                          exit={{ scaleY: 0, opacity: 0 }}
                          transition={{ duration: 0.18, ease: EASE.out }}
                        />
                      )}
                    </AnimatePresence>
                  </span>

                  <div className="ws-row-body">
                    {isConfirming ? (
                      <div
                        className="ws-confirm-inline"
                        role="alertdialog"
                        aria-label={`Confirm removal of ${workspace.name}`}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <span className="ws-pop-badge" aria-hidden>
                          <Trash2 size={12} strokeWidth={1.75} />
                        </span>
                        <span className="ws-pop-text">
                          <span className="ws-pop-name">Remove {workspace.name}</span>
                          <span className="ws-pop-count">
                            {count > 0 ? `${count} pane${count === 1 ? '' : 's'} go with it` : 'workspace only'}
                          </span>
                        </span>
                        <div className="ws-confirm-actions">
                          <button
                            className="ws-pop-yes"
                            title={`Remove ${workspace.name}`}
                            aria-label={`Confirm: remove ${workspace.name} and ${count} panes`}
                            onClick={(e) => {
                              e.stopPropagation()
                              void remove(workspace.uid, workspace.name)
                            }}
                          >
                            <Check size={14} strokeWidth={2.4} />
                          </button>
                          <button
                            className="ws-pop-no"
                            title="Keep it"
                            aria-label={`Keep ${workspace.name}`}
                            onClick={(e) => {
                              e.stopPropagation()
                              setConfirmingUid(null)
                            }}
                          >
                            <X size={12} strokeWidth={1.75} />
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="ws-row-line">
                        <button
                      className="ws-select"
                      onClick={() => {
                        if (editingUid === workspace.uid || draggingUid) return
                        selectWorkspace(workspace.uid)
                        // Pinned stays open: the whole point of docking it is to
                        // keep using it across several switches.
                        if (!pinned) close()
                      }}
                      aria-current={isActive}
                      title={tip}
                    >
                      <span
                        className="ws-avatar"
                        style={{ ['--ws-hue' as string]: String(hueFor(workspace.uid)) }}
                        aria-hidden
                      >
                        {isRemote ? (
                          workspace.kind === 'Wsl' ? (
                            <Box size={11} strokeWidth={2.2} />
                          ) : (
                            <Server size={11} strokeWidth={2.2} />
                          )
                        ) : (
                          icon
                        )}
                      </span>
                      <span className="ws-text">
                        {editingUid === workspace.uid ? (
                          <input
                            ref={renameInputRef}
                            type="text"
                            className="ws-rename-input"
                            value={renameValue}
                            onChange={(e) => setRenameValue(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault()
                                e.stopPropagation()
                                void commitRename(workspace.uid, renameValue)
                              } else if (e.key === 'Escape') {
                                e.preventDefault()
                                e.stopPropagation()
                                setEditingUid(null)
                              }
                            }}
                            onBlur={() => {
                              void commitRename(workspace.uid, renameValue)
                            }}
                            onClick={(e) => e.stopPropagation()}
                          />
                        ) : (
                          <>
                            <span
                              className="ws-name"
                              onDoubleClick={(e) => {
                                e.stopPropagation()
                                setEditingUid(workspace.uid)
                                setRenameValue(workspace.name)
                              }}
                              title={`${tip} (Double-click to rename)`}
                            >
                              {workspace.name}
                              {isRemote && (
                                <span className="ws-remote-badge" aria-hidden>
                                  {workspace.kind === 'Wsl' ? (
                                    <Box size={9} strokeWidth={2} />
                                  ) : (
                                    <Server size={9} strokeWidth={2} />
                                  )}
                                </span>
                              )}
                            </span>
                            <span className={`ws-count${count === 0 ? ' is-empty' : ''}`} aria-label={`${count} panes`}>
                              {count}
                            </span>
                          </>
                        )}
                      </span>
                    </button>

                  <button
                    className={`ws-more-btn${menuTarget?.uid === workspace.uid ? ' is-open' : ''}`}
                    title="Workspace options"
                    aria-label={`Options for ${workspace.name}`}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation()
                      const rect = e.currentTarget.getBoundingClientRect()
                      setMenuTarget({ uid: workspace.uid, x: rect.right + 6, y: rect.top - 4 })
                    }}
                  >
                    <MoreHorizontal size={13} strokeWidth={1.8} />
                  </button>
                </div>
              )}
                {wsForwards.length > 0 && (
                  <span className="ws-forwards">
                    {wsForwards.map((forward) => (
                      <span className="ws-fwd-chip" key={forward.id}>
                        <button
                          className="ws-fwd-open"
                          title={`localhost:${forward.localPort} → ${forward.remoteHost}:${forward.remotePort} — open in a browser pane`}
                          onClick={(e) => {
                            e.stopPropagation()
                            void openBrowserAt(forward.localPort)
                          }}
                        >
                          <ArrowLeftRight size={9} strokeWidth={2} />
                          {forward.remotePort}→{forward.localPort}
                        </button>
                        <button
                          className="ws-fwd-stop"
                          title="Stop this forward"
                          aria-label={`Stop forward of remote port ${forward.remotePort}`}
                          onClick={(e) => {
                            e.stopPropagation()
                            void window.pano.remote.stopForward(forward.id)
                          }}
                        >
                          <X size={9} strokeWidth={2} />
                        </button>
                      </span>
                    ))}
                  </span>
                )}
              </div>
            </Reorder.Item>
              )
            })}
          </Reorder.Group>
        </div>

        <footer className="ws-rail-foot">
          <span className="ws-rail-foot-info">
            {workspaces.length} space{workspaces.length === 1 ? '' : 's'}
          </span>
          <p className="ws-rail-hint">
            <kbd>Ctrl</kbd>
            <kbd>Tab</kbd>
          </p>
        </footer>
      </motion.aside>

      <AnimatePresence>
        {menuTarget && targetWs && (
          <div
            className="ws-menu-backdrop"
            onClick={() => setMenuTarget(null)}
            onContextMenu={(e) => {
              e.preventDefault()
              setMenuTarget(null)
            }}
          >
            <motion.div
              className="ws-context-menu"
              style={{
                left: Math.max(12, Math.min(menuTarget.x, window.innerWidth - 195)),
                top: Math.max(12, Math.min(menuTarget.y, window.innerHeight - 200))
              }}
              initial={{ opacity: 0, scale: 0.94 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.94 }}
              transition={motionEnabled ? { duration: 0.12, ease: EASE.out } : { duration: 0.001 }}
              onClick={(e) => e.stopPropagation()}
            >
              {targetWs.path && targetWs.kind !== 'Ssh' && targetWs.kind !== 'Wsl' && (
                <button
                  className="ws-menu-item"
                  onClick={() => {
                    setMenuTarget(null)
                    void window.pano.shell.openExternal(targetWs.path)
                  }}
                >
                  <ExternalLink size={13} strokeWidth={1.8} />
                  <span>Open in File Explorer</span>
                </button>
              )}
              {(targetWs.kind === 'Ssh' || targetWs.kind === 'Wsl') && (
                <>
                  <button
                    className="ws-menu-item"
                    onClick={() => {
                      setMenuTarget(null)
                      useStore.getState().openPortForwardDialog(targetWs.uid)
                    }}
                  >
                    <ArrowLeftRight size={13} strokeWidth={1.8} />
                    <span>Forward port…</span>
                  </button>
                  {serverFor(targetWs)?.kind === 'Ssh' && (
                    <button
                      className="ws-menu-item"
                      onClick={() => {
                        const server = serverFor(targetWs)
                        setMenuTarget(null)
                        if (server) {
                          useStore.getState().openRemoteDialog({
                            step: 'edit',
                            draft: { ...server },
                            serverId: server.id
                          })
                        }
                      }}
                    >
                      <Server size={13} strokeWidth={1.8} />
                      <span>Edit server…</span>
                    </button>
                  )}
                </>
              )}
              <button
                className="ws-menu-item"
                onClick={() => {
                  setMenuTarget(null)
                  setEditingUid(targetWs.uid)
                  setRenameValue(targetWs.name)
                }}
              >
                <Edit2 size={13} strokeWidth={1.8} />
                <span>Rename Workspace</span>
              </button>
              {targetCount > 0 && (
                <button
                  className="ws-menu-item"
                  onClick={() => {
                    setMenuTarget(null)
                    const store = useStore.getState()
                    const toClose = Object.values(store.panes).filter(
                      (p) => p.workspaceUid === targetWs.uid
                    )
                    for (const pane of toClose) {
                      store.removePane(pane.uid)
                      void window.pano.panes.remove(pane.uid)
                    }
                    pushToast('info', `Closed ${toClose.length} pane${toClose.length === 1 ? '' : 's'} in ${targetWs.name}`)
                  }}
                >
                  <XCircle size={13} strokeWidth={1.8} />
                  <span>Close All Panes ({targetCount})</span>
                </button>
              )}
              <div className="ws-menu-divider" />
              <button
                className="ws-menu-item is-danger"
                onClick={() => {
                  setMenuTarget(null)
                  setConfirmingUid(targetWs.uid)
                }}
              >
                <Trash2 size={13} strokeWidth={1.8} />
                <span>Remove Workspace</span>
              </button>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </>
  )
}

