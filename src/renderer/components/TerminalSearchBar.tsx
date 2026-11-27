/**
 * Find-in-pane search bar.
 *
 * The Avalonia build had `TerminalLinks`-style link detection plus search;
 * here xterm.js's `SearchAddon` does the matching, but the *bar* is this
 * component. It overlays the pane's own chrome so it costs no layout and does
 * not reflow the grid.
 *
 * Keyboard: Enter / Shift+Enter step, Escape closes, Ctrl+F opens.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'
import { useStore } from '@renderer/state/store'
import { comboFromEvent } from '@shared/keymap'

export interface SearchController {
  /**
   * Step to the next or previous match. Returns whether one was found *and*
   * reports the total and the current index, so the bar can show `3/17` — the
   * Avalonia build did, and without it there is no way to tell a one-match search
   * from the last of forty, which is the number a user actually wants.
   */
  find(needle: string, forward: boolean): { found: boolean; total: number; index: number }
}

interface Props {
  paneUid: string
  getController: (uid: string) => SearchController | undefined
}

export function TerminalSearchBar({ paneUid, getController }: Props): JSX.Element {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [missed, setMissed] = useState(false)
  /** `{ total, index }` of the current match, or null before the first step. */
  const [counts, setCounts] = useState<{ total: number; index: number } | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const step = useCallback(
    (forward: boolean) => {
      const controller = getController(paneUid)
      if (!controller || !query) return
      const result = controller.find(query, forward)
      setMissed(!result.found)
      setCounts(result.found && result.total > 0 ? { total: result.total, index: result.index } : null)
    },
    [getController, paneUid, query]
  )

  /** Clear the count whenever the query changes; the old total is meaningless. */
  const onQuery = (value: string): void => {
    setQuery(value)
    setCounts(null)
    setMissed(false)
  }

  const close = (): void => {
    setOpen(false)
    setCounts(null)
    setMissed(false)
  }

  /*
   * Ctrl+F opens the bar. Ctrl+Shift+F is the Avalonia build's shortcut and is
   * kept as an alias so muscle memory transfers.
   *
   * The active-pane guard is load-bearing, not defensive. This component is
   * mounted once per terminal pane — including panes parked off-canvas in other
   * workspaces, which stay mounted so their PTYs keep running — and the listener
   * is on `window`, so without it a single Ctrl+F opened a find bar on every
   * terminal in the app. `BrowserPane` guards the same way; see `AGENTS.md`.
   *
   * Capture phase, for the same reason `TerminalPane`'s local chords and the
   * global keymap use it: xterm's textarea cancels (and stops) every key it
   * consumes after writing it to the PTY, so a bubble listener never sees
   * Ctrl+F while this pane's own terminal has focus — which is exactly when
   * someone wants to search their scrollback. The `stopPropagation` keeps `^F`
   * out of the shell: the press belongs to find now.
   */
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      // The user's binding, not a literal — plus Ctrl+Shift+F, the Avalonia
      // build's shortcut, kept as an alias so muscle memory transfers. An
      // explicit binding for that alias wins: the keymap handler runs first
      // in capture and stops the chord before this listener ever sees it.
      const combo = comboFromEvent(event)
      if (!combo) return
      const find = useStore.getState().keymap.findInPane
      if (combo !== find && combo !== 'ctrl+shift+f') return
      if (useStore.getState().activePaneUid !== paneUid) return
      event.preventDefault()
      event.stopPropagation()
      setOpen(true)
      setMissed(false)
      window.setTimeout(() => inputRef.current?.focus(), 0)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [paneUid])

  // While the bar is open it owns Enter / Shift+Enter / Escape / F3.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!open) return
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpen(false)
        setMissed(false)
        return
      }
      if (event.key === 'Enter') {
        event.preventDefault()
        step(!event.shiftKey)
        return
      }
      if (event.key === 'F3' || (event.ctrlKey && event.key.toLowerCase() === 'g')) {
        event.preventDefault()
        step(!event.shiftKey)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, step])

  useEffect(() => {
    if (!open) return
    // Search as the user types, but only past the first character — a
    // single-character query matches almost everything and flashes "no match".
    if (query.length < 2) {
      setMissed(false)
      return
    }
    step(true)
  }, [open, query, step])

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="pane-search glass"
          initial={{ opacity: 0, y: -6, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -4, scale: 0.98 }}
          transition={{ type: 'spring', stiffness: 520, damping: 38 }}
          role="search"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <Search size={13} strokeWidth={1.75} />
          <input
            ref={inputRef}
            className="pane-search-input"
            value={query}
            spellCheck={false}
            placeholder="Find in pane"
            aria-label="Find in pane"
            onChange={(e) => onQuery(e.target.value)}
          />
          <button className="pane-action" title="Previous (Shift+Enter)" aria-label="Previous match" onClick={() => step(false)}>
            <ChevronUp size={12} strokeWidth={1.75} />
          </button>
          <button className="pane-action" title="Next (Enter)" aria-label="Next match" onClick={() => step(true)}>
            <ChevronDown size={12} strokeWidth={1.75} />
          </button>
          {/*
            `index/total`. It is the only signal of how much is left to step
            through, and the Avalonia build showed it. Polite rather than
            assertive: Enter fires this on every press, and interrupting the user
            for each one would make the key unusable with a screen reader.
          */}
          <span
            className={`pane-search-count${missed ? ' is-missed' : ''}`}
            aria-live="polite"
            aria-atomic="true"
          >
            {missed ? 'No matches' : counts ? `${counts.index}/${counts.total}` : ''}
          </span>
          <button
            className="pane-action"
            title="Close (Escape)"
            aria-label="Close search"
            onClick={close}
          >
            <X size={12} strokeWidth={1.75} />
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  )
}