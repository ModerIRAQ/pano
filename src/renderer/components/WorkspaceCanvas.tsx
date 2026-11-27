/**
 * The workspace canvas: wallpaper, ambient wash, drop indicator and every pane.
 *
 * The workspace switch is the one animation in the app that must be able to be
 * interrupted. Holding Ctrl+Tab should land on whichever workspace the user
 * releases on, not queue up a slide per press — so the slide is a single motion
 * value with two sequential spring segments, and a new request during the
 * outgoing segment restarts from the current position instead of snapping.
 *
 * The store holds the switch as `pendingWorkspaceUid` and the canvas commits it
 * at the midpoint, which is why the outgoing content can slide left and the
 * incoming content can slide in from the right rather than the new content
 * appearing to fly off in the wrong direction.
 *
 * Panes of every workspace stay mounted: switching must never kill a running
 * shell, which is why the slide moves one container instead of remounting the
 * tree.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AnimatePresence,
  animate,
  motion,
  useMotionValue,
  useSpring,
  useTransform
} from 'motion/react'
import { useShallow } from 'zustand/react/shallow'
import { orderVisiblePanes } from '@shared/layout'
import { isAgentVisible, type AgentEntry } from '@shared/agents'
import { selectAllPanes, useStore } from '@renderer/state/store'
import { EASE, useMotionEnabled } from '@renderer/motion/springs'
import { Switch } from '@renderer/settings/controls'
import { PaneFrame } from './PaneFrame'
import { ToolGlyph } from './ToolIcon'
import { getThemeDefaultWallpaper, resolveWallpaperPreset } from '@renderer/assets/wallpapers'
import {
  ArrowRight,
  Globe,
  Minus,
  Play,
  Plus,
  Settings as SettingsIcon,
  Sparkles,
  SquareTerminal
} from 'lucide-react'

/** How far the wallpaper leans on a switch, in pixels. Deliberately small. */
const PARALLAX = 14
/** Constant overscan so the lean can never expose an edge of the image. */
const BACKDROP_OVERSCAN = 1.06

const OUT_MS = 240
const IN_MS = 300

/** Pointer distance from the window top that reveals the auto-hidden title bar. */
const TITLE_REVEAL_PX = 14
/** Once revealed, keep the bar open until the pointer is this far down. */
const TITLE_KEEP_PX = 48

export function WorkspaceCanvas(): JSX.Element {
  // Every pane in every workspace stays mounted; `layoutPanes` is the subset the
  // grid arranges. Rendering only the active workspace would unmount the rest,
  // and mounting a terminal pane is what starts its PTY — so switching away
  // would kill the shell, and any long-running agent CLI inside it.
  const panes = useStore(useShallow(selectAllPanes))
  const layoutPanes = useStore(
    useShallow((s) => {
      const workspace = s.workspaces.find((w) => w.uid === s.selectedWorkspaceUid)
      if (!workspace) return []
      // Focus-aware canvas order: the focused pane occupies slot 0 of the
      // grid, and the helper ignores a stale focus uid (closed pane, other
      // workspace) so the layout never reshapes around a ghost.
      return orderVisiblePanes(
        s.paneOrder.filter((uid) => s.panes[uid]?.workspaceUid === workspace.uid),
        s.focusedPaneUid
      )
    })
  )

  const workspaces = useStore((s) => s.workspaces)
  const selectedWorkspaceUid = useStore((s) => s.selectedWorkspaceUid)
  const pendingWorkspaceUid = useStore((s) => s.pendingWorkspaceUid)
  const settings = useStore((s) => s.settings)
  const canvas = useStore((s) => s.canvas)
  const activePaneUid = useStore((s) => s.activePaneUid)
  const focusedPaneUid = useStore((s) => s.focusedPaneUid)
  const setSplitRatio = useStore((s) => s.setSplitRatio)
  const [isDraggingSplit, setIsDraggingSplit] = useState(false)
  const backgroundDataUrl = useStore((s) => s.backgroundDataUrl)
  /** OS reduce-motion or the setting; collapses every JS animation below. */
  const motionEnabled = useMotionEnabled(settings.reduceMotion)

  /*
   * A workspace's own background image, resolved through main.
   *
   * Keyed by workspace uid and cached for the session: the workspace slide
   * animation crosses between two of them, and reading the file on every frame of
   * that would be both slow and visibly steppy if the read is not instantaneous.
   */
  const workspaceBackgrounds = useRef(new Map<string, string | null>())
  const [workspaceDataUrl, setWorkspaceDataUrl] = useState<string | null>(null)

  useEffect(() => {
    const ws = workspaces.find((w) => w.uid === selectedWorkspaceUid)
    const path = ws?.backgroundImagePath?.trim() ?? ''
    if (!path) {
      setWorkspaceDataUrl(null)
      return
    }
    const cached = workspaceBackgrounds.current.get(path)
    if (cached !== undefined) {
      setWorkspaceDataUrl(cached)
      return
    }
    // Marked before the read so a second effect run while the promise is in
    // flight does not issue the same request twice.
    workspaceBackgrounds.current.set(path, null)
    let cancelled = false
    void window.pano.settings.pickImageDataUrl(path).then((dataUrl) => {
      if (!cancelled) {
        workspaceBackgrounds.current.set(path, dataUrl)
        setWorkspaceDataUrl(dataUrl)
      }
    })
    return () => {
      cancelled = true
    }
  }, [workspaces, selectedWorkspaceUid])
  const commitWorkspace = useStore((s) => s.commitWorkspace)
  const workspace = workspaces.find((w) => w.uid === selectedWorkspaceUid)
  const effectiveWallpaper = useMemo(() => {
    const rawPath = workspace?.backgroundImagePath?.trim() || settings.backgroundImagePath?.trim()
    if (rawPath === 'none' || rawPath === 'ambient') return null
    if (rawPath) {
      const preset = resolveWallpaperPreset(rawPath)
      if (preset) return preset
      if (workspace?.backgroundImagePath?.trim()) return workspaceDataUrl
      return backgroundDataUrl
    }
    return getThemeDefaultWallpaper(settings.theme)
  }, [workspace?.backgroundImagePath, settings.backgroundImagePath, workspaceDataUrl, backgroundDataUrl, settings.theme])

  const slide = useMotionValue(0)
  const smoothSlide = useSpring(slide, { stiffness: 340, damping: 36, mass: 0.9, restDelta: 0.4 })
  const running = useRef<{ stop: () => void } | null>(null)

  const distance = Math.max(200, canvas.width * 0.4)
  const visibleSet = useMemo(() => new Set(layoutPanes), [layoutPanes])

  // ---- draggable split divider -------------------------------------------
  const dividerInfo = useMemo(() => {
    if (layoutPanes.length < 2) return null
    const isTwoPane = layoutPanes.length === 2 && !focusedPaneUid
    const isFocusSplit = !!focusedPaneUid && layoutPanes.length > 1
    if (!isTwoPane && !isFocusSplit) return null

    const leftUid = isFocusSplit ? focusedPaneUid : layoutPanes[0]
    const rightUid = isFocusSplit ? layoutPanes.find((u) => u !== focusedPaneUid) : layoutPanes[1]
    if (!leftUid || !rightUid) return null

    const rectLeft = panes.find((p) => p.uid === leftUid)?.rect
    const rectRight = panes.find((p) => p.uid === rightUid)?.rect
    if (!rectLeft || !rectRight) return null

    const x = rectLeft.x + rectLeft.width
    const width = Math.max(10, rectRight.x - x)
    const y = rectLeft.y
    const height = rectLeft.height
    const totalW = rectRight.x + rectRight.width - rectLeft.x

    return { x, width, y, height, leftX: rectLeft.x, totalW, isFocusSplit }
  }, [layoutPanes, focusedPaneUid, panes])

  const onDividerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    setIsDraggingSplit(true)
  }

  const onDividerPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingSplit || !dividerInfo || !selectedWorkspaceUid) return
    const currentW = e.clientX - dividerInfo.leftX
    const ratio = Math.max(0.2, Math.min(0.85, currentW / dividerInfo.totalW))
    setSplitRatio(selectedWorkspaceUid, ratio)
  }

  const onDividerPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    setIsDraggingSplit(false)
    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      /* ignore */
    }
  }

  const onDividerDoubleClick = () => {
    if (!selectedWorkspaceUid || !dividerInfo) return
    setSplitRatio(selectedWorkspaceUid, dividerInfo.isFocusSplit ? 0.65 : 0.5)
  }

  // ---- the switch --------------------------------------------------------
  useEffect(() => {
    if (!pendingWorkspaceUid || pendingWorkspaceUid === selectedWorkspaceUid) return

    // Interrupt whatever was in flight and start again from where we are.
    // Reduce-motion collapses the slide to an instant commit — the switch is
    // state, and the state still changes.
    running.current?.stop()
    const outMs = motionEnabled ? OUT_MS : 0
    const controls = animate(
      slide,
      -distance,
      motionEnabled ? { duration: OUT_MS / 1000, ease: EASE.out } : { duration: 0.001 }
    )
    running.current = controls

    const commit = window.setTimeout(() => {
      commitWorkspace()
      // Come back in from the right so the motion reads as a continuous handoff
      // rather than a loop.
      const back = animate(
        slide,
        0,
        motionEnabled ? { duration: IN_MS / 1000, ease: EASE.out } : { duration: 0.001 }
      )
      running.current = back
      back.finished.then(() => {
        if (running.current === back) running.current = null
      }).catch(() => undefined)
    }, outMs)

    return () => {
      window.clearTimeout(commit)
      controls.stop()
    }
  }, [pendingWorkspaceUid, selectedWorkspaceUid, distance, slide, commitWorkspace, motionEnabled])

// ---- ambient parallax --------------------------------------------------
  /*
   * The wallpaper leans a little with the switch.
   *
   * It used to follow the slide at full amplitude with a softer spring, which meant
   * the image travelled 40% of the canvas width and then sprang back — the wallpaper
   * appeared to slide across the room every time a workspace changed, and because
   * `initial={{ scale: 1.04 }}` animated down to exactly 1, the image also shrank to
   * its own edge and could expose a seam at the extremes.
   *
   * So the lean is a small fraction of the slide, and the overscan is a constant
   * rather than an entrance animation: a wallpaper is the room, not an object in it,
   * and it should not visibly move when you change rooms.
   */
  const backdropX = useSpring(smoothSlide, { stiffness: 90, damping: 26 })
  const backdropLean = useTransform(backdropX, [-distance, 0], [-PARALLAX, 0], {
    clamp: true
  })


  useEffect(() => () => running.current?.stop(), [])

  /**
   * Measure the canvas with a ResizeObserver rather than a window resize
   * listener. The element only exists once the app is ready, and it changes size
   * for reasons the window does not know about (a pane animation, a DPI change,
   * the AI bar appearing), so observing the element is both simpler and more
   * correct.
   */
  const canvasRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const node = canvasRef.current
    if (!node) return
    const measure = (): void => {
      const rect = node.getBoundingClientRect()
      useStore.getState().setCanvas({ width: rect.width, height: rect.height })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])


/*
 * Auto-hide title bar.
 *
 * Two thresholds, and the gap between them is deliberate hysteresis: 14px at
 * the very top reveals the bar, and once revealed, staying anywhere inside
 * 48px keeps it there. A single 48px threshold — which is what this used —
 * meant merely hovering the top of a top-row pane popped the bar open.
 *
 * This listener hears the full width because the hidden bar is
 * `-webkit-app-region: no-drag` (see components.css). While it stayed a drag
 * region, Chromium swallowed every pointermove over it; only the no-drag
 * buttons received a move, so the bar opened near them and stayed shut over
 * the middle of the top edge. The 6px drag strip remains captioned, so that
 * one band cannot reveal — it is the always-available window grab fallback.
 */
  const onPointerMove = useCallback(
    (event: PointerEvent): void => {
      const top = event.clientY
      const revealed = useStore.getState().titleBarHovered
      useStore.getState().setTitleBarHovered(revealed ? top <= TITLE_KEEP_PX : top <= TITLE_REVEAL_PX)
    },
    []
  )

  useEffect(() => {
    if (!settings.autoHideTitleBar) return
    window.addEventListener('pointermove', onPointerMove, { passive: true })
    return () => window.removeEventListener('pointermove', onPointerMove)
  }, [onPointerMove, settings.autoHideTitleBar])

  return (
    <div
      id="pano-canvas"
      ref={canvasRef}
      className="workspace-canvas"
      style={{ ['--pane-radius' as string]: `${settings.toolCornerRadius}px` }}
    >
{/*
        The wallpaper — only when someone chose one.

        A photo renders here when the workspace sets `backgroundImagePath` or
        the global settings do; the scrim under it is the legibility floor that
        keeps pane text readable over an arbitrary picture. With no photo, the
        room is the theme's own ambient field (`.canvas-ambient` below): four
        oversized washes in the theme's hues over the shell base, so switching
        theme recolours the largest surface in the window, not just the chrome.
        The bundled aurora photo survives only as a brand scene (splash,
        landing) — a working canvas reads calmer with a field than with a
        photograph competing through every translucent pane.

        The image *and* the opacity are per-workspace when the workspace sets them
        and global otherwise. `WorkspaceRecord.backgroundImagePath` and
        `.backgroundOpacity` were already loaded, persisted and editable, and then
        never read here — so a workspace with its own background silently used the
        global one. Avalonia honoured both.
      */}
      {effectiveWallpaper && (
        <motion.div
          className="canvas-backdrop"
          style={{
            opacity: workspace?.backgroundOpacity ?? settings.backgroundOpacity,
            x: backdropLean
          }}
          /*
           * Constant overscan, not an entrance animation. The lean translates this
           * element, so a scale that animated down to exactly 1 would let the image
           * reach its own edge and show a seam at the extremes.
           */
          initial={{ scale: BACKDROP_OVERSCAN }}
        >
          <img
            src={effectiveWallpaper}
            alt=""
            draggable={false}
            decoding="async"
          />
          {/* Keeps the UI legible over a bright image without dimming the whole
              thing — a vignette plus a top scrim, rather than a flat opacity. */}
          <span className="canvas-backdrop-scrim" aria-hidden />
        </motion.div>
      )}

      {/* An empty workspace should feel like a room, not a void. */}
<div className="canvas-ambient" aria-hidden />

      <motion.div className="canvas-panes" style={{ x: smoothSlide }}>
        <AnimatePresence initial={false}>
          {panes.map((pane) => (
            <PaneFrame
              key={pane.uid}
              pane={pane}
              index={layoutPanes.indexOf(pane.uid)}
              visible={visibleSet.has(pane.uid)}
              active={visibleSet.has(pane.uid) && pane.uid === activePaneUid}
            />
          ))}
        </AnimatePresence>
      </motion.div>

      {dividerInfo && (
        <div
          className={`pane-split-divider${isDraggingSplit ? ' is-dragging' : ''}`}
          style={{
            left: dividerInfo.x,
            top: dividerInfo.y,
            width: dividerInfo.width,
            height: dividerInfo.height
          }}
          onPointerDown={onDividerPointerDown}
          onPointerMove={onDividerPointerMove}
          onPointerUp={onDividerPointerUp}
          onPointerCancel={onDividerPointerUp}
          onDoubleClick={onDividerDoubleClick}
          title="Drag to resize split (Double-click to reset)"
        >
          <span className="pane-split-divider-line" aria-hidden />
          <span className="pane-split-divider-handle" aria-hidden />
        </div>
      )}

      {/* An empty workspace should offer the next action, not sit blank. The
          landing owns the no-workspaces state, so this renders only when a
          workspace exists and has no panes. */}
      {workspaces.length > 0 && layoutPanes.length === 0 && <EmptyWorkspace />}

    </div>
  )
}

/**
 * What an empty workspace offers.
 *
 * It used to be three keyboard hints and a sentence, which is a fine answer to "how
 * do I start" for someone who already knows the shortcuts and a useless one for
 * everyone else. It is a placeholder for the thing the user came to do, so it lists
 * their tools and opens one on a click.
 *
 * The count and the toggle are here as well as in Settings, and both write to the
 * same place. They are the same decision — how many panes a new workspace opens — and
 * two controls that could disagree would be worse than one control in the wrong spot.
 */
function EmptyWorkspace(): JSX.Element {
  const settings = useStore((s) => s.settings)
  const workspaces = useStore((s) => s.workspaces)
  const selectedWorkspaceUid = useStore((s) => s.selectedWorkspaceUid)
  const [starting, setStarting] = useState<string | null>(null)

  const workspace = useMemo(
    () => workspaces.find((w) => w.uid === selectedWorkspaceUid),
    [workspaces, selectedWorkspaceUid]
  )

  /*
   * Configured tools are the instant fallback; the main process answers with
   * the same list plus catalog agents and a live PATH check. Treating the
   * fallback as installed only affects the few frames before that reply.
   */
  const [agents, setAgents] = useState<AgentEntry[]>(() =>
    settings.tools
      .filter((tool) => tool.name.trim().length > 0)
      .map((tool, index) => ({
        key: `tool:${index}`,
        name: tool.name,
        command: tool.command,
        installed: true,
        configured: true,
        launchDirectly: tool.launchDirectly
      }))
  )
  const agentSeq = useRef(0)

  const loadAgents = useCallback((): void => {
    const seq = ++agentSeq.current
    void window.pano.settings
      .agents()
      .then((next) => {
        if (seq === agentSeq.current) setAgents(next)
      })
      .catch((err: Error) => {
        console.error('Failed to load agent detection:', err)
      })
  }, [])

  useEffect(() => {
    loadAgents()
  }, [loadAgents, settings.tools])

  // Installing a CLI while the card is visible should surface it on return.
  useEffect(() => {
    window.addEventListener('focus', loadAgents)
    return () => window.removeEventListener('focus', loadAgents)
  }, [loadAgents])

  const visibleAgents = useMemo(
    () => agents.filter((agent) => isAgentVisible(agent, settings.showUndetectedAgents)),
    [agents, settings.showUndetectedAgents]
  )

  const setShowAll = useCallback(async (next: boolean): Promise<void> => {
    useStore.getState().setSettings({ showUndetectedAgents: next })
    try {
      await window.pano.settings.patch({ showUndetectedAgents: next })
    } catch (err) {
      console.error('Failed to save agent visibility:', err)
    }
  }, [])

  const maxCount = 8

  // Resolve per-workspace seed setting or fallback to global settings
  const wsSeed = selectedWorkspaceUid ? settings.workspaceSeedSettings?.[selectedWorkspaceUid] : undefined
  const seedToolCount = Math.min(
    maxCount,
    Math.max(1, wsSeed !== undefined ? wsSeed.seedToolCount : (settings.seedWorkspaceToolCount || 1))
  )

  const updateSeedCount = useCallback(
    async (nextCount: number) => {
      const clampedCount = Math.min(maxCount, Math.max(1, nextCount))
      const nextMap = {
        ...(settings.workspaceSeedSettings ?? {}),
        ...(selectedWorkspaceUid
          ? { [selectedWorkspaceUid]: { seedToolCount: clampedCount } }
          : {})
      }

      // 1. Optimistically update local store for instant UI response
      useStore.getState().setSettings({
        seedWorkspaceToolCount: clampedCount,
        workspaceSeedSettings: nextMap
      })

      // 2. Persist to SQLite backend via IPC so it never reverts
      try {
        await window.pano.settings.patch({
          seedWorkspaceToolCount: clampedCount,
          workspaceSeedSettings: nextMap
        })
      } catch (err) {
        console.error('Failed to save tool launch count:', err)
      }
    },
    [maxCount, settings.workspaceSeedSettings, selectedWorkspaceUid]
  )

  const open = useCallback(
    async (kind: 'Terminal' | 'Browser', toolName?: string, key?: string) => {
      if (starting) return
      // When tool or terminal is launched, spawn chosen number of panes (browser is always 1)
      const count = kind === 'Browser' ? 1 : Math.max(1, seedToolCount)
      setStarting(key ?? toolName ?? kind)
      try {
        for (let i = 0; i < count; i++) {
          const pane = await window.pano.panes.add({ kind, toolName })
          // A missing tool already raised its dialog; do not stack one per pane.
          if (!pane) break
        }
      } finally {
        setStarting(null)
      }
    },
    [starting, seedToolCount]
  )

  return (
    <motion.div
      className="canvas-empty"
      initial={{ opacity: 0, scale: 0.98, y: 14 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      transition={{ duration: 0.35, ease: EASE.out }}
    >
      <div className="canvas-empty-hub">
        <div className="empty-hub-glow" aria-hidden />

        {/* Hub Header */}
        <div className="empty-hub-header">
          {workspace && (
            <div className="empty-hub-badge">
              <div className="empty-hub-ws-pill">
                <span className="empty-hub-ws-dot" />
                <span className="empty-hub-ws-name">{workspace.name}</span>
              </div>
            </div>
          )}
          <h2 className="empty-hub-title">Initialize Workspace</h2>
          <p className="empty-hub-subtitle">
            Spawn your environment below. Panes tile automatically across the canvas.
          </p>
        </div>

        {/* Primary Launchers Triad */}
        <div className="empty-primary-grid">
          {/* Terminal Card */}
          <button
            type="button"
            className={`empty-card empty-card-terminal ${starting === 'Terminal' ? 'is-loading' : ''}`}
            disabled={starting !== null}
            onClick={() => void open('Terminal')}
          >
            <div className="empty-card-glow" aria-hidden />
            <div className="empty-card-header">
              <div className="empty-card-icon-badge">
                <SquareTerminal size={20} strokeWidth={2} />
              </div>
              <div className="empty-card-shortcut">
                <kbd>Ctrl</kbd>
                <kbd>T</kbd>
              </div>
            </div>
            <div className="empty-card-body">
              <div className="empty-card-title">Terminal</div>
              <div className="empty-card-desc">ConPTY · PowerShell / Shell</div>
            </div>
            <div className="empty-card-action">
              <span>
                {starting === 'Terminal'
                  ? 'Spawning...'
                  : seedToolCount > 1
                    ? `Launch ${seedToolCount} Shells`
                    : 'Launch Shell'}
              </span>
              <ArrowRight size={13} className="empty-card-arrow" />
            </div>
          </button>

          {/* Browser Card */}
          <button
            type="button"
            className={`empty-card empty-card-browser ${starting === 'Browser' ? 'is-loading' : ''}`}
            disabled={starting !== null}
            onClick={() => void open('Browser')}
          >
            <div className="empty-card-glow" aria-hidden />
            <div className="empty-card-header">
              <div className="empty-card-icon-badge">
                <Globe size={20} strokeWidth={2} />
              </div>
              <div className="empty-card-shortcut">
                <kbd>Ctrl</kbd>
                <kbd>B</kbd>
              </div>
            </div>
            <div className="empty-card-body">
              <div className="empty-card-title">Browser</div>
              <div className="empty-card-desc">Isolated Chromium Guest</div>
            </div>
            <div className="empty-card-action">
              <span>{starting === 'Browser' ? 'Opening...' : 'Open Webview'}</span>
              <ArrowRight size={13} className="empty-card-arrow" />
            </div>
          </button>

          {/* Spotlight Card */}
          <button
            type="button"
            className="empty-card empty-card-spotlight"
            disabled={starting !== null}
            onClick={() => useStore.getState().setSpotlight(true)}
          >
            <div className="empty-card-glow" aria-hidden />
            <div className="empty-card-header">
              <div className="empty-card-icon-badge">
                <Sparkles size={20} strokeWidth={2} />
              </div>
              <div className="empty-card-shortcut">
                <kbd>Ctrl</kbd>
                <kbd>K</kbd>
              </div>
            </div>
            <div className="empty-card-body">
              <div className="empty-card-title">Spotlight</div>
              <div className="empty-card-desc">Command Palette &amp; Search</div>
            </div>
            <div className="empty-card-action">
              <span>Open Palette</span>
              <ArrowRight size={13} className="empty-card-arrow" />
            </div>
          </button>
        </div>

        {/* Agents & Tools Section */}
        <div className="empty-tools-section">
          <div className="empty-section-header">
            <div className="empty-section-title">
              <span>Agents &amp; Tools</span>
              <span className="empty-section-count">{visibleAgents.length}</span>
            </div>
            <div className="empty-section-actions">
              <div
                className="empty-show-all"
                title="Also show agents that are not installed or not on PATH"
              >
                <span>Show all</span>
                <Switch
                  label="Show all agents"
                  checked={settings.showUndetectedAgents}
                  onChange={(next) => void setShowAll(next)}
                />
              </div>
              <button
                type="button"
                className="empty-section-link"
                onClick={() => window.pano.app.command('open-settings')}
                title="Configure tools in Settings"
              >
                <SettingsIcon size={12} strokeWidth={2} />
                <span>Manage</span>
              </button>
            </div>
          </div>

          {visibleAgents.length > 0 ? (
            <div className="empty-tools-grid">
              {visibleAgents.map((agent) => {
                const missing = agent.launchDirectly && !agent.installed
                const isToolStarting = starting === agent.key
                return (
                  <button
                    key={agent.key}
                    type="button"
                    className={`empty-tool-item${isToolStarting ? ' is-loading' : ''}${missing ? ' is-missing' : ''}`}
                    disabled={starting !== null}
                    onClick={() => void open('Terminal', agent.name, agent.key)}
                    title={`${agent.command}${missing ? ' · not installed or not on PATH' : ''}${seedToolCount > 1 ? ` · Spawns ${seedToolCount} panes` : ''}`}
                  >
                    <ToolGlyph name={agent.name} command={agent.command} size={18} />
                    <div className="empty-tool-info">
                      <span className="empty-tool-name">{agent.name}</span>
                      <span className="empty-tool-sub">
                        <span className="empty-tool-cmd">{agent.command}</span>
                        {missing && <span className="empty-tool-badge">Not installed</span>}
                      </span>
                    </div>
                    <div className="empty-tool-play" aria-hidden>
                      {isToolStarting ? (
                        <span className="empty-tool-spinner" />
                      ) : seedToolCount > 1 ? (
                        <span className="empty-tool-multiplier">×{seedToolCount}</span>
                      ) : (
                        <Play size={11} fill="currentColor" strokeWidth={0} />
                      )}
                    </div>
                  </button>
                )
              })}
            </div>
          ) : (
            <div className="empty-tools-suggest">
              <span>
                {settings.showUndetectedAgents
                  ? 'No agents available. Add one in Settings.'
                  : 'No installed agents detected. Turn on Show all to see every agent.'}
              </span>
              <button
                type="button"
                className="empty-suggest-btn"
                onClick={() => window.pano.app.command('open-settings')}
              >
                <Plus size={13} strokeWidth={2.5} />
                <span>Add Tool in Settings</span>
              </button>
            </div>
          )}
        </div>

        {/* Footer: Tool Spawn Count & Speed Chords */}
        <div className="empty-hub-footer">
          {visibleAgents.length > 0 && (
            <div className="empty-seed-bar">
              <span className="empty-seed-label">Panes per tool launch</span>
              <div className="empty-seed-stepper">
                <button
                  type="button"
                  className="empty-step-btn"
                  disabled={seedToolCount <= 1}
                  onClick={() => void updateSeedCount(seedToolCount - 1)}
                  aria-label="Decrease tool count"
                >
                  <Minus size={12} strokeWidth={2.5} />
                </button>
                <span className="empty-step-val">{seedToolCount}</span>
                <button
                  type="button"
                  className="empty-step-btn"
                  disabled={seedToolCount >= maxCount}
                  onClick={() => void updateSeedCount(seedToolCount + 1)}
                  aria-label="Increase tool count"
                >
                  <Plus size={12} strokeWidth={2.5} />
                </button>
              </div>
            </div>
          )}

          <div className="empty-keys-ribbon">
            <span className="empty-key-item">
              <kbd>Ctrl</kbd>
              <kbd>T</kbd> Terminal
            </span>
            <span className="empty-key-dot">·</span>
            <span className="empty-key-item">
              <kbd>Ctrl</kbd>
              <kbd>B</kbd> Browser
            </span>
            <span className="empty-key-dot">·</span>
            <span className="empty-key-item">
              <kbd>Ctrl</kbd>
              <kbd>K</kbd> Spotlight
            </span>
            <span className="empty-key-dot">·</span>
            <span className="empty-key-item">
              <kbd>Ctrl</kbd>
              <kbd>Tab</kbd> Spaces
            </span>
          </div>
        </div>
      </div>
    </motion.div>
  )
}
