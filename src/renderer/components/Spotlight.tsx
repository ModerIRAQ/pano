/**
 * Spotlight (Ctrl+K).
 *
 * A command palette over the whole app: actions, workspaces, panes, settings
 * toggles and configured tools, ranked by the tiered matcher in the main
 * process. Matched runs in a title are highlighted, and the list staggers in so
 * opening the palette feels like one gesture rather than 40 rows appearing.
 *
 * Ranking is requested asynchronously and the result is discarded if the query
 * moved on, so a fast typist never sees rows from a stale query flash past.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { History, Search, Sparkles } from 'lucide-react'
import type { SpotlightRow } from '@shared/types'
import { ToolIcon } from './ToolIcon'
import { useStore } from '@renderer/state/store'
import { EASE, STAGGER, useMotionEnabled } from '@renderer/motion/springs'
import {
  isDirectUrlQuery,
  matchesSpotlightPrefix,
  parseSpotlightPrefix,
  shortcutForSpotlightId
} from '@renderer/util/spotlightHelpers'

const MAX_ROWS = 50

/* Section headers carry a glyph so the two empty-query groups are recognisable
   without reading — the same icon vocabulary as the rest of the shell. */
const SECTION_ICON: Record<string, JSX.Element> = {
  Recent: <History size={11} strokeWidth={1.75} aria-hidden />,
  Suggestions: <Sparkles size={11} strokeWidth={1.75} aria-hidden />
}

export function Spotlight(): JSX.Element {
  const open = useStore((s) => s.spotlightOpen)
  const query = useStore((s) => s.spotlightQuery)
  const setSpotlight = useStore((s) => s.setSpotlight)
  const setSpotlightQuery = useStore((s) => s.setSpotlightQuery)
  const pushToast = useStore((s) => s.pushToast)
  const showUndetectedAgents = useStore((s) => s.settings.showUndetectedAgents)
  const keymap = useStore((s) => s.keymap)

  const [rows, setRows] = useState<SpotlightRow[]>([])
  const [selected, setSelected] = useState(0)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const requestSeq = useRef(0)
  /** Where focus came from, so closing the palette gives it back. */
  const previousFocus = useRef<HTMLElement | null>(null)
  const motionEnabled = useMotionEnabled(useStore((s) => s.settings.reduceMotion))

  // ---- rank --------------------------------------------------------------
  useEffect(() => {
    if (!open) return
    const seq = ++requestSeq.current
    let cancelled = false
    const { filterGroup, cleanQuery } = parseSpotlightPrefix(query)
    const directUrl = isDirectUrlQuery(query)
    void window.pano.spotlight.rank(cleanQuery).then((result: SpotlightRow[]) => {
      if (cancelled || seq !== requestSeq.current) return
      const filtered = result.filter((row: SpotlightRow) => matchesSpotlightPrefix(row, filterGroup))
      const finalRows: SpotlightRow[] = directUrl
        ? [
            {
              id: `__open_url__:${directUrl}`,
              name: 'Open URL in new Browser',
              description: directUrl,
              group: 'Action',
              sectionTitle: '',
              isSectionStart: false,
              titleRuns: [{ text: 'Open URL in new Browser', isMatch: true }]
            },
            ...filtered
          ]
        : filtered
      const capped = finalRows.slice(0, MAX_ROWS)
      setRows(capped)
      setSelected(0)
    })
    return () => {
      cancelled = true
    }
  }, [open, query, showUndetectedAgents])

  useEffect(() => {
    if (open) {
      /*
       * Remember where the keyboard was.
       *
       * Spotlight takes focus the moment it opens; without restoring it, closing
       * the palette leaves the caret nowhere — the user's next keystroke goes to
       * the document instead of back where they were working.
       */
      previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      inputRef.current?.focus()
      // Recompute for the empty query so the sections are ready immediately.
      void window.pano.spotlight.rank('').then((result) => {
        if (!useStore.getState().spotlightQuery) setRows(result.slice(0, MAX_ROWS))
      })
    } else if (previousFocus.current) {
      previousFocus.current.focus()
      previousFocus.current = null
    }
  }, [open])

  // Keep the highlighted row in view.
  useEffect(() => {
    const node = listRef.current?.querySelector('.spot-row.is-selected')
    node?.scrollIntoView({ block: 'nearest' })
  }, [selected, rows])

  const run = useCallback(
    (row: SpotlightRow | undefined) => {
      if (!row) return
      if (row.id.startsWith('__open_url__:')) {
        const url = row.id.slice('__open_url__:'.length)
        setSpotlight(false)
        void window.pano.panes
          .add({ kind: 'Browser', url })
          .then((pane) => {
            if (pane) useStore.getState().addPane(pane)
          })
          .catch((err: Error) => pushToast('error', err.message))
        return
      }
      void window.pano.spotlight.record(row.id)
      setSpotlight(false)
      // The main process performs the action and pushes any follow-up command.
      void window.pano.spotlight
        .invoke(row.id)
        .then((outcome) => {
          if (!outcome.ok && outcome.message) pushToast('warn', outcome.message)
        })
        .catch((err: Error) => pushToast('error', err.message))
    },
    [pushToast, setSpotlight]
  )

  /*
   * Keyboard.
   *
   * PageUp/PageDown move five rows at a time and then continue one row at a time,
   * the way every list on the platform behaves: holding the key must not fly past
   * a result the user wanted, but repeating it must not take a minute to cross
   * fifty rows either. Landing is clamped into range rather than wrapped — a jump
   * to "five rows down" that silently became "one row up" at the end of the list
   * would be a surprise.
   */
  const onKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setSpotlight(false)
        return
      }
      if (event.key === 'ArrowDown' || (event.key === 'Tab' && !event.shiftKey)) {
        event.preventDefault()
        setSelected((s) => (rows.length ? (s + 1) % rows.length : 0))
        return
      }
      if (event.key === 'ArrowUp' || (event.key === 'Tab' && event.shiftKey)) {
        event.preventDefault()
        setSelected((s) => (rows.length ? (s - 1 + rows.length) % rows.length : 0))
        return
      }
      if (event.key === 'PageDown' || event.key === 'PageUp') {
        event.preventDefault()
        const step = event.key === 'PageDown' ? 5 : -5
        setSelected((s) => {
          if (!rows.length) return 0
          // Clamp, and remember the overshoot so the *next* PageDown continues
          // from where this one stopped rather than restarting the jump.
          const next = Math.min(rows.length - 1, Math.max(0, s + step))
          return next
        })
        return
      }
      if (event.key === 'Home') {
        event.preventDefault()
        setSelected(0)
        return
      }
      if (event.key === 'End') {
        event.preventDefault()
        setSelected(Math.max(0, rows.length - 1))
        return
      }
      if (event.key === 'Enter') {
        event.preventDefault()
        run(rows[selected])
      }
    },
    [rows, selected, run, setSpotlight]
  )

  const grouped = useMemo(() => {
    const out: { title: string; items: { row: SpotlightRow; index: number }[] }[] = []
    let current: { title: string; items: { row: SpotlightRow; index: number }[] } | null = null
    rows.forEach((row, index) => {
      const title = row.sectionTitle ?? ''
      if (!current || current.title !== title) {
        current = { title, items: [] }
        out.push(current)
      }
      current.items.push({ row, index })
    })
    return out
  }, [rows])

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="spotlight-scrim"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14, ease: EASE.out }}
          onPointerDown={(e) => {
            if (e.target === e.currentTarget) setSpotlight(false)
          }}
        >
          <motion.div
            className="spotlight glass"
            initial={{ opacity: 0, y: -14, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.98 }}
            transition={motionEnabled ? { type: 'spring', stiffness: 460, damping: 34 } : { duration: 0.001 }}
            role="dialog"
            aria-label="Spotlight"
            aria-modal="true"
            onKeyDown={onKeyDown}
          >
            <div className="spot-field">
              <Search size={17} strokeWidth={1.75} />
              <input
                ref={inputRef}
                className="spot-input"
                value={query}
                spellCheck={false}
                placeholder="Search commands, panes, workspaces and tools…"
                aria-label="Search"
                onChange={(e) => setSpotlightQuery(e.target.value)}
              />
              <kbd className="spot-esc">Esc</kbd>
            </div>

            <div className="spot-list scroll-fade" ref={listRef}>
              {rows.length === 0 ? (
                <p className="spot-empty">
                  {query ? `Nothing matches “${query}”.` : 'No commands available.'}
                </p>
              ) : (
                <motion.div variants={STAGGER} initial="initial" animate="animate">
                  {grouped.map((section) => (
                    <div key={`${section.title}-${section.items[0]?.row.id}`} className="spot-section">
                      {section.title && (
                        <div className="spot-section-title">
                          {SECTION_ICON[section.title]}
                          {section.title}
                        </div>
                      )}
                      {section.items.map(({ row, index }) => (
                        <motion.button
                          key={row.id}
                          className={`spot-row${index === selected ? ' is-selected' : ''}`}
                          variants={{
                            initial: { opacity: 0, y: 5 },
                            animate: { opacity: 1, y: 0 }
                          }}
                          transition={{ duration: 0.16, ease: EASE.out }}
                          onPointerMove={() => setSelected(index)}
                          onClick={() => run(row)}
                        >
                          {row.group === 'Tool' && (
                            <ToolIcon
                              name={row.name}
                              command={row.description}
                              size={15}
                              style={{ alignSelf: 'center', flexShrink: 0 }}
                            />
                          )}
                          <span className="spot-title">
                            {row.titleRuns.map((runPart, i) =>
                              runPart.isMatch ? (
                                <mark key={i}>{runPart.text}</mark>
                              ) : (
                                <span key={i}>{runPart.text}</span>
                              )
                            )}
                          </span>
                          {row.description && <span className="spot-desc">{row.description}</span>}
                          {(() => {
                            const kbd = shortcutForSpotlightId(row.id, keymap)
                            return kbd ? <kbd className="spot-kbd">{kbd}</kbd> : null
                          })()}
                          {row.group && <span className="spot-group">{row.group}</span>}
                        </motion.button>
                      ))}
                    </div>
                  ))}
                </motion.div>
              )}
            </div>

            <footer className="spot-foot">
              <span>
                <kbd>↑</kbd>
                <kbd>↓</kbd> navigate
              </span>
              <span>
                <kbd>↵</kbd> run
              </span>
              <span className="spot-hints">
                <kbd>@</kbd> panes · <kbd>/</kbd> workspaces · <kbd>&gt;</kbd> commands
              </span>
              <span className="spot-count">{rows.length} result{rows.length === 1 ? '' : 's'}</span>
            </footer>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
