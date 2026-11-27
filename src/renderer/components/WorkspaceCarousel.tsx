/**
 * The workspace carousel (Ctrl+Tab).
 *
 * Shows every workspace at full visual clarity inside a unified glass switcher
 * deck — never greying out or shrinking the currently active workspace. Each
 * card renders its actual wallpaper backdrop, live miniature pane layout
 * (respecting focus mode and custom split ratios), tool icons, and an explicit
 * "Active" badge on the currently open workspace.
 */
import { useCallback, useEffect, useMemo } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { CornerDownLeft, Globe, Layers, LayoutGrid } from 'lucide-react'
import { ToolIcon, getToolFormalName } from './ToolIcon'
import { computeLayout, orderVisiblePanes } from '@shared/layout'
import { useStore } from '@renderer/state/store'
import { EASE } from '@renderer/motion/springs'
import { getThemeDefaultWallpaper, resolveWallpaperPreset } from '@renderer/assets/wallpapers'
import type { WorkspaceRecord } from '@shared/types'
import type { PaneView } from '@renderer/state/store'

/** The preview stage inside a card. */
const STAGE_W = 308
const STAGE_H = 174

export function WorkspaceCarousel(): JSX.Element | null {
  const peek = useStore((s) => s.workspacePeek)
  const workspaceCount = useStore((s) => s.workspaces.length)
  const open = peek !== null && workspaceCount > 1

  return (
    <AnimatePresence>
      {open && <WorkspaceCarouselDeck active={peek!} />}
    </AnimatePresence>
  )
}

function WorkspaceCarouselDeck({ active }: { active: number }): JSX.Element {
  const workspaces = useStore((s) => s.workspaces)
  const selectedWorkspaceUid = useStore((s) => s.selectedWorkspaceUid)
  const focusedPaneUid = useStore((s) => s.focusedPaneUid)
  const splitRatios = useStore((s) => s.splitRatios)
  const settings = useStore((s) => s.settings)
  const backgroundDataUrl = useStore((s) => s.backgroundDataUrl)
  const panes = useStore((s) => s.panes)
  const paneOrder = useStore((s) => s.paneOrder)
  const paneBusy = useStore((s) => s.paneBusy)

  const commit = useStore((s) => s.commitWorkspacePeek)
  const dismiss = useStore((s) => s.cancelWorkspacePeek)
  const step = useStore((s) => s.stepWorkspacePeek)

  /*
   * Pane order is the canvas's own order, so the preview and the grid agree.
   * Filtering the record alone would put panes in insertion order and quietly
   * mis-preview any workspace the user has rearranged.
   */
  const byWorkspace = useMemo(() => {
    const grouped = new Map<string, PaneView[]>()
    for (const uid of paneOrder) {
      const pane = panes[uid]
      if (!pane || !pane.workspaceUid) continue
      const list = grouped.get(pane.workspaceUid)
      if (list) list.push(pane)
      else grouped.set(pane.workspaceUid, [pane])
    }
    return grouped
  }, [paneOrder, panes])

  /*
   * Capture-phase keyboard navigation while the switcher is open:
   * - Arrow keys / Tab: step selection
   * - Enter / Space: commit highlighted workspace
   * - 1..9: jump directly to workspace N
   */
  const onKey = useCallback(
    (event: KeyboardEvent): void => {
      if (useStore.getState().workspacePeek === null) return

      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        event.stopPropagation()
        commit()
        return
      }

      if (
        !event.ctrlKey &&
        !event.altKey &&
        !event.metaKey &&
        event.key >= '1' &&
        event.key <= '9'
      ) {
        const idx = Number(event.key) - 1
        if (idx < useStore.getState().workspaces.length) {
          event.preventDefault()
          event.stopPropagation()
          commit(idx)
          return
        }
      }

      if (event.key === 'Tab' && !event.ctrlKey) {
        event.preventDefault()
        event.stopPropagation()
        step(event.shiftKey ? -1 : 1)
        return
      }

      const delta =
        event.key === 'ArrowRight' || event.key === 'ArrowDown'
          ? 1
          : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
            ? -1
            : 0
      if (delta === 0) return
      event.preventDefault()
      event.stopPropagation()
      step(delta)
    },
    [commit, step]
  )

  useEffect(() => {
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onKey])

  return (
    <motion.div
      className="ws-carousel-scrim"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.16, ease: EASE.out }}
      onClick={dismiss}
    >
      <motion.div
        className="ws-carousel glass"
        role="dialog"
        aria-label="Workspaces"
        onClick={(event) => event.stopPropagation()}
        initial={{ opacity: 0, y: 14, scale: 0.975 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 8, scale: 0.985 }}
        transition={{ duration: 0.2, ease: EASE.out }}
      >
        <div className="ws-carousel-header">
          <div className="ws-carousel-title-group">
            <span className="ws-carousel-icon" aria-hidden>
              <Layers size={14} strokeWidth={2} />
            </span>
            <span className="ws-carousel-title">Workspaces</span>
            <span className="ws-carousel-badge">{workspaces.length}</span>
          </div>
          <div className="ws-carousel-hints" aria-hidden>
            <span className="ws-carousel-hint">
              <kbd>←</kbd>
              <kbd>→</kbd> Cycle
            </span>
            <span className="ws-carousel-hint">
              <kbd>Enter</kbd> Switch
            </span>
            <span className="ws-carousel-hint">
              <kbd>1–{Math.min(9, workspaces.length)}</kbd> Jump
            </span>
            <span className="ws-carousel-hint">
              <kbd>Esc</kbd> Close
            </span>
          </div>
        </div>

        <div className="ws-carousel-track">
          {workspaces.map((workspace, index) => {
            const wsPanes = byWorkspace.get(workspace.uid) ?? []
            const rawPath =
              workspace.backgroundImagePath?.trim() || settings.backgroundImagePath?.trim()
            const wallpaper =
              rawPath === 'none' || rawPath === 'ambient'
                ? null
                : rawPath
                  ? (resolveWallpaperPreset(rawPath) ?? backgroundDataUrl)
                  : getThemeDefaultWallpaper(settings.theme)

            return (
              <PeekCard
                key={workspace.uid}
                index={index}
                workspace={workspace}
                panes={wsPanes}
                paneBusy={paneBusy}
                focusedPaneUid={focusedPaneUid}
                splitRatio={splitRatios[workspace.uid]}
                wallpaper={wallpaper}
                isCurrent={workspace.uid === selectedWorkspaceUid}
                selected={index === active}
                onHover={() => {
                  if (useStore.getState().workspacePeek !== index) {
                    useStore.setState({ workspacePeek: index })
                  }
                }}
                onPick={() => commit(index)}
              />
            )
          })}
        </div>
      </motion.div>
    </motion.div>
  )
}

interface CardProps {
  index: number
  workspace: WorkspaceRecord
  panes: PaneView[]
  paneBusy: Record<string, boolean>
  focusedPaneUid: string | null
  splitRatio?: number
  wallpaper: string | null
  isCurrent: boolean
  selected: boolean
  onHover(): void
  onPick(): void
}

function PeekCard({
  index,
  workspace,
  panes,
  paneBusy,
  focusedPaneUid,
  splitRatio,
  wallpaper,
  isCurrent,
  selected,
  onHover,
  onPick
}: CardProps): JSX.Element {
  const cancelWorkspacePeek = useStore((s) => s.cancelWorkspacePeek)

  const orderedPanes = useMemo(() => {
    const uids = panes.map((p) => p.uid)
    const validFocus = focusedPaneUid && uids.includes(focusedPaneUid) ? focusedPaneUid : null
    const orderedUids = orderVisiblePanes(uids, validFocus)
    const map = new Map(panes.map((p) => [p.uid, p]))
    return {
      list: orderedUids.map((u) => map.get(u)!).filter(Boolean),
      focusedUid: validFocus
    }
  }, [panes, focusedPaneUid])

  const rects = useMemo(
    () =>
      computeLayout({
        width: STAGE_W,
        height: STAGE_H,
        paneCount: orderedPanes.list.length,
        focusedUid: orderedPanes.focusedUid,
        splitRatio,
        gridPadding: 10,
        gridGap: 6,
        titleBarVisible: false,
        aiBarVisible: false
      }),
    [orderedPanes.list.length, orderedPanes.focusedUid, splitRatio]
  )

  const termCount = panes.filter((p) => p.kind === 'Terminal').length
  const browserCount = panes.filter((p) => p.kind === 'Browser').length
  const summaryLabel = useMemo(() => {
    if (panes.length === 0) return 'No open panes'
    const parts: string[] = []
    if (termCount > 0) parts.push(`${termCount} ${termCount === 1 ? 'shell' : 'shells'}`)
    if (browserCount > 0) parts.push(`${browserCount} ${browserCount === 1 ? 'web' : 'webs'}`)
    return parts.join(' · ')
  }, [panes.length, termCount, browserCount])

  return (
    <motion.button
      type="button"
      className={`ws-peek${selected ? ' is-selected' : ''}${isCurrent ? ' is-current' : ''}`}
      aria-current={selected}
      onMouseEnter={onHover}
      onClick={onPick}
      animate={{ y: selected ? -3 : 0 }}
      transition={{ type: 'spring', stiffness: 620, damping: 42, mass: 0.7 }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          cancelWorkspacePeek()
        }
      }}
    >
      <span className="ws-peek-head">
        <span className="ws-peek-title-row">
          <span className="ws-peek-index">{index + 1}</span>
          <span className="ws-peek-name">{workspace.name}</span>
        </span>
        <span className="ws-peek-badges">
          {isCurrent && (
            <span className="ws-peek-current-pill">
              <span className="ws-peek-current-dot" />
              Active
            </span>
          )}
          {selected && !isCurrent && (
            <span className="ws-peek-switch-pill" aria-hidden>
              <CornerDownLeft size={10} strokeWidth={2.2} />
            </span>
          )}
        </span>
      </span>

      <span className="ws-peek-stage">
        {wallpaper ? (
          <img
            src={wallpaper}
            alt=""
            className="ws-peek-wallpaper"
            draggable={false}
            decoding="async"
          />
        ) : null}
        <span className="ws-peek-wall" aria-hidden />
        {orderedPanes.list.length === 0 ? (
          <span className="ws-peek-blank">
            <LayoutGrid size={18} strokeWidth={1.6} />
            <span>Empty workspace</span>
          </span>
        ) : (
          orderedPanes.list.map((pane, idx) => {
            const rect = rects[idx]
            if (!rect) return null
            const busy = pane.kind === 'Terminal' ? Boolean(paneBusy[pane.uid]) : pane.loading
            const sublabel =
              pane.kind === 'Browser'
                ? hostOf(pane.url || 'New Tab')
                : (pane.foregroundProcessName || pane.startupCommand
                    ? getToolFormalName(pane.foregroundProcessName, pane.startupCommand, pane.title)
                    : 'shell')
            return (
              <span
                key={pane.uid}
                className={`ws-peek-pane kind-${pane.kind}${busy ? ' is-busy' : ''}`}
                style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
              >
                <span className="ws-peek-pane-head">
                  <span className="ws-peek-pane-icon">
                    {pane.kind === 'Browser' ? <GlobeGlyph /> : <TerminalGlyph pane={pane} />}
                  </span>
                  <span className="ws-peek-pane-name">{pane.nickname || pane.title}</span>
                  <span className={`ws-peek-pane-dot${busy ? ' is-busy' : ''}`} />
                </span>
                <span className="ws-peek-pane-body">
                  <span className="ws-peek-pane-sub">{sublabel}</span>
                </span>
              </span>
            )
          })
        )}
      </span>

      <span className="ws-peek-foot">
        <span className="ws-peek-count">{summaryLabel}</span>
        {panes.length > 0 && (
          <span className="ws-peek-tool-strip" aria-hidden>
            {panes.slice(0, 5).map((pane) => (
              <span key={pane.uid} className={`ws-peek-mini-chip kind-${pane.kind}`}>
                {pane.kind === 'Browser' ? <GlobeGlyph /> : <TerminalGlyph pane={pane} />}
              </span>
            ))}
            {panes.length > 5 && <span className="ws-peek-mini-more">+{panes.length - 5}</span>}
          </span>
        )}
      </span>
    </motion.button>
  )
}

/** `https://example.com/a/b?c=1` → `example.com`. Falls back to the raw string. */
function hostOf(url: string): string {
  const match = /^[a-z]+:\/\/([^/?#]+)/i.exec(url)
  return match ? match[1] : url
}

function TerminalGlyph({ pane }: { pane: PaneView }): JSX.Element {
  return (
    <ToolIcon
      name={pane.foregroundProcessName || pane.startupCommand || pane.nickname || pane.title}
      command={pane.startupCommand}
      size={11}
    />
  )
}

function GlobeGlyph(): JSX.Element {
  return <Globe size={11} strokeWidth={1.75} />
}
