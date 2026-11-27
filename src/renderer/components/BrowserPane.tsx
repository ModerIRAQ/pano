/**
 * Browser pane chrome: the toolbar, the find bar and the page.
 *
 * The page is a `<webview>`, the same out-of-process Chromium view the Avalonia
 * build used (via WebView2 in a clipped panel), but as a DOM child — so ordinary
 * CSS clips, rounds and stacks it. See `.browser-frame` for the one CSS rule that
 * is load-bearing, and `BrowserSurface` for why `src` must not come from state.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Code,
  ExternalLink,
  Lock,
  RotateCw,
  Search,
  X,
  ZoomIn,
  ZoomOut
} from 'lucide-react'
import { normalizeBrowserInput } from '@renderer/util/url'
import { comboFromEvent } from '@shared/keymap'
import { useStore, type PaneView } from '@renderer/state/store'
import { EASE } from '@renderer/motion/springs'

interface Props {
  pane: PaneView
}

/**
 * The page.
 *
 * The `<webview>` lives here, as an ordinary child of the pane, and CSS lays it
 * out — which is the entire reason this is a webview and not a
 * `WebContentsView`. A native view is composited by the OS *above* the renderer,
 * so nothing in CSS can contain it and it paints over the pane's own chrome,
 * sibling panes, Spotlight and the confirm dialogs. See `.browser-frame`.
 */
export function BrowserSurface({ pane }: { pane: PaneView }): JSX.Element {
  /*
   * The destination is captured once, at mount.
   *
   * It must not come from `pane.url`: that field updates on every navigation, so
   * using it as `src` — or in the element's `key` — tears the element down
   * mid-navigation. A destroyed `<webview>` whose guest is still alive renders
   * Electron's "out of context" error page, and the pane reloads on every link
   * click. Navigations go through `browser.navigate`, which drives the same guest
   * without remounting.
   */
  const [initialSrc] = useState(() => pane.url?.trim() || 'about:blank')
  const wiredFor = useRef<string | null>(null)

  /*
   * `getWebContentsId()` throws unless the element is attached *and* has emitted
   * `dom-ready`, and it exists on the prototype from the start — so it may only be
   * called from inside the event. That call is what hands main the handle it needs
   * to navigate, search and script the page without a renderer round trip.
   *
   * React invokes a ref callback on *every* render, so the ref guard is what keeps
   * these listeners registered once per element; re-adding them per render would
   * leak and re-fire the attach path continuously.
   */
  const attach = useCallback(
    (element: HTMLWebViewElement | null): void => {
      if (!element || wiredFor.current === element.getAttribute('src')) return
      wiredFor.current = element.getAttribute('src')

      element.addEventListener(
        'dom-ready',
        () => {
          try {
            const id = element.getWebContentsId()
            if (id > 0) void window.pano.browser.attach(pane.uid, id)
          } catch {
            // The element was torn down between the event and this handler.
          }
        },
        { once: true }
      )

      const makeActive = (): void => {
        useStore.getState().setActivePane(pane.uid)
      }

      element.addEventListener('focus', makeActive)
      element.addEventListener('focusin', makeActive)
      element.addEventListener('pointerdown', makeActive, true)
      element.addEventListener('mousedown', makeActive, true)

      // Surfaced in the pane rather than swallowed: a webview that fails to load
      // used to be a console.warn and a blank rectangle. Only main-frame
      // failures get the banner — a broken subresource is the page's problem —
      // and -3 is ERR_ABORTED, which a superseded navigation reports and which
      // is not a failure.
      element.addEventListener('did-fail-load', (event) => {
        const e = event as Event & { errorCode?: number; errorDescription?: string; isMainFrame?: boolean }
        if (e.isMainFrame === false || e.errorCode === -3) return
        const description = e.errorDescription || `Load failed (${e.errorCode ?? 'unknown'})`
        useStore.getState().setBrowserState(pane.uid, { error: description })
      })
    },
    [pane.uid]
  )

  return (
    <div className="browser-surface" onPointerDown={() => useStore.getState().setActivePane(pane.uid)}>
      <webview
        /* Keyed by pane identity only — see the note above. */
        key={pane.uid}
        ref={attach}
        className="browser-frame"
        src={initialSrc}
        partition={`persist:pano-browser-${pane.uid}`}
        // Security posture: no popups, no node, sandboxed.
        // `allowpopups` is omitted deliberately — the default is `false`,
        // and passing it as a boolean triggers a React DOM warning because
        // Electron's `<webview>` treats it as a string attribute.
        webpreferences="contextIsolation=yes, nodeIntegration=no, sandbox=yes, spellcheck=yes"
      />
    </div>
  )
}

export function BrowserPane({ pane }: Props): JSX.Element {
  const setBrowserState = useStore((s) => s.setBrowserState)
  const setActivePane = useStore((s) => s.setActivePane)
  const [draft, setDraft] = useState(pane.url)
  const [editing, setEditing] = useState(false)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const findRef = useRef<HTMLInputElement | null>(null)
  const [finding, setFinding] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findCounts, setFindCounts] = useState<{ matches: number; active: number } | null>(null)
  /** Live zoom factor; reactive state so the toolbar percentage indicator updates. */
  const [zoomFactor, setZoomFactor] = useState(1)

  const urlDetails = useMemo(() => {
    if (!pane.url) return null
    try {
      const u = new URL(pane.url)
      const isSecure = u.protocol === 'https:'
      const isLocal = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '::1'
      return {
        hostname: u.hostname + (u.port ? `:${u.port}` : ''),
        isSecure,
        isLocal,
        pathname: u.pathname === '/' ? '' : u.pathname
      }
    } catch {
      return null
    }
  }, [pane.url])

  /*
   * Register the pane with main, once.
   *
   * There is deliberately no geometry here. The page is positioned by the overlay
   * from a measured anchor, so the old bounds-sync path — and the drift bugs that
   * came with it — does not exist.
   */
  useEffect(() => {
    void window.pano.browser.open({ uid: pane.uid, url: pane.url || null })
    return () => {
      void window.pano.browser.close(pane.uid)
    }
  }, [pane.uid])

  useEffect(() => {
    if (finding) findRef.current?.focus()
  }, [finding])

  // Browser pane keyboard chords: Ctrl+F for find, Ctrl+L for address bar, Ctrl+R / F5 for reload.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (useStore.getState().activePaneUid !== pane.uid) return

      const combo = comboFromEvent(event)
      if (combo && combo === useStore.getState().keymap.findInPane) {
        event.preventDefault()
        setFinding(true)
        return
      }

      const isCmdOrCtrl = event.ctrlKey || event.metaKey

      // Ctrl+L -> focus address bar and select text
      if (isCmdOrCtrl && event.key.toLowerCase() === 'l' && !event.shiftKey && !event.altKey) {
        event.preventDefault()
        event.stopPropagation()
        setEditing(true)
        setTimeout(() => {
          inputRef.current?.focus()
          inputRef.current?.select()
        }, 10)
        return
      }

      // Ctrl+R or F5 -> reload browser
      if (((isCmdOrCtrl && event.key.toLowerCase() === 'r') || event.key === 'F5') && !event.shiftKey && !event.altKey) {
        event.preventDefault()
        event.stopPropagation()
        void window.pano.browser.reload(pane.uid)
        return
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [pane.uid])

  useEffect(() => {
    if (!editing) setDraft(pane.url)
  }, [pane.url, editing])

  useEffect(() => {
    if (editing) inputRef.current?.focus()
  }, [editing])

  /*
   * One `nav` payload carries URL, title and loading state: the page element
   * reports them together, so three separate channels would only add a chance for
   * the toolbar to disagree with itself.
   */
  useEffect(() => {
    const offNav = window.pano.browser.onNav((payload) => {
      if (payload.uid !== pane.uid) return
      setBrowserState(pane.uid, {
        url: payload.url,
        title: payload.title,
        loading: payload.loading,
        browserReady: true,
        // A new attempt clears the banner; a completion does not resurrect one.
        ...(payload.loading ? { error: null } : {})
      })
    })
    const offFind = window.pano.browser.onFindResult((payload) => {
      if (payload.uid === pane.uid) setFindCounts({ matches: payload.matches, active: payload.active })
    })
    return () => {
      offNav()
      offFind()
    }
  }, [pane.uid, setBrowserState])

  const submit = useCallback(() => {
    const url = normalizeBrowserInput(draft)
    if (url) void window.pano.browser.navigate(pane.uid, url)
    setEditing(false)
    inputRef.current?.blur()
  }, [draft, pane.uid])

  return (
    <div className="pane-body pane-browser" onPointerDown={() => setActivePane(pane.uid)}>
      <div className="browser-toolbar" onPointerDown={() => setActivePane(pane.uid)}>
        <button
          className="pane-action"
          title="Back"
          aria-label="Go back"
          onClick={() => void window.pano.browser.back(pane.uid)}
        >
          <ChevronLeft size={13} strokeWidth={1.75} />
        </button>
        <button
          className="pane-action"
          title="Forward"
          aria-label="Go forward"
          onClick={() => void window.pano.browser.forward(pane.uid)}
        >
          <ChevronRight size={13} strokeWidth={1.75} />
        </button>
        <button
          className="pane-action"
          title="Reload"
          aria-label="Reload"
          onClick={() => void window.pano.browser.reload(pane.uid)}
        >
          <RotateCw size={13} strokeWidth={1.75} />
        </button>

        <div className="browser-address">
          <AnimatePresence initial={false} mode="wait">
            {editing ? (
              <motion.input
                key="edit"
                ref={inputRef}
                className="browser-address-input"
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.12, ease: EASE.out }}
                value={draft}
                placeholder="Search or type a URL"
                aria-label="Address"
                onChange={(e) => setDraft(e.target.value)}
                onBlur={submit}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') submit()
                  if (e.key === 'Escape') {
                    setDraft(pane.url)
                    setEditing(false)
                  }
                }}
              />
            ) : (
              <motion.button
                key="view"
                className="browser-address-text"
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.12, ease: EASE.out }}
                onClick={() => setEditing(true)}
                title={pane.url}
              >
                {urlDetails ? (
                  <span className="browser-pill-content">
                    {urlDetails.isLocal ? (
                      <span className="browser-pill-badge browser-pill-local">local</span>
                    ) : urlDetails.isSecure ? (
                      <Lock size={10} className="browser-pill-lock" />
                    ) : null}
                    <span className="browser-pill-host">{urlDetails.hostname}</span>
                    <span className="browser-pill-sep">·</span>
                    <span className="browser-pill-title">{pane.title || urlDetails.pathname || 'New tab'}</span>
                  </span>
                ) : (
                  pane.title || 'New tab'
                )}
              </motion.button>
            )}
          </AnimatePresence>
          <span className={`browser-progress${pane.loading ? ' is-loading' : ''}`} aria-hidden />
        </div>

        <button
          className="pane-action"
          title="Open in your real browser"
          aria-label="Open in your browser"
          onClick={() => void window.pano.shell.openExternal(pane.url)}
        >
          <ExternalLink size={13} strokeWidth={1.75} />
        </button>
        <span className="browser-zoom">
          <button
            className="pane-action"
            title="Zoom out"
            aria-label="Zoom out"
            onClick={() => {
              const next = Math.max(0.3, Math.round((zoomFactor - 0.1) * 10) / 10)
              setZoomFactor(next)
              void window.pano.browser.zoom(pane.uid, -0.1)
            }}
          >
            <ZoomOut size={13} strokeWidth={1.75} />
          </button>
          <button
            className="pane-action"
            title="Reset zoom"
            aria-label="Reset zoom"
            onClick={() => {
              const diff = 1 - zoomFactor
              setZoomFactor(1)
              void window.pano.browser.zoom(pane.uid, diff)
            }}
          >
            <span className="browser-zoom-value">{Math.round(zoomFactor * 100)}%</span>
          </button>
          <button
            className="pane-action"
            title="Zoom in"
            aria-label="Zoom in"
            onClick={() => {
              const next = Math.min(3.0, Math.round((zoomFactor + 0.1) * 10) / 10)
              setZoomFactor(next)
              void window.pano.browser.zoom(pane.uid, 0.1)
            }}
          >
            <ZoomIn size={13} strokeWidth={1.75} />
          </button>
        </span>
        <button
          className="pane-action"
          title="Find in page (Ctrl+F)"
          aria-label="Find in page"
          onClick={() => setFinding(true)}
        >
          <Search size={13} strokeWidth={1.75} />
        </button>
        <button
          className="pane-action"
          title="Developer tools"
          aria-label="Open developer tools"
          onClick={() => void window.pano.browser.devtools(pane.uid, true)}
        >
          <Code size={13} strokeWidth={1.75} />
        </button>
      </div>

      {pane.error && (
        <div className="browser-error" role="alert">
          <span className="browser-error-text">{pane.error}</span>
          <button
            className="browser-error-retry"
            onClick={() => void window.pano.browser.reload(pane.uid)}
          >
            Retry
          </button>
        </div>
      )}

      <AnimatePresence>
        {finding && (
          <motion.div
            className="pane-search glass"
            initial={{ opacity: 0, y: -6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.98 }}
            transition={{ type: 'spring', stiffness: 520, damping: 38 }}
            role="search"
          >
            <Search size={13} strokeWidth={1.75} />
            <input
              ref={findRef}
              className="pane-search-input"
              value={findQuery}
              spellCheck={false}
              placeholder="Find in page"
              aria-label="Find in page"
              onChange={(e) => {
                setFindQuery(e.target.value)
                setFindCounts(null)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void window.pano.browser.find(pane.uid, findQuery, !e.shiftKey).then(setFindCounts)
                }
                if (e.key === 'Escape') {
                  e.preventDefault()
                  setFinding(false)
                }
              }}
            />
            <button
              className="pane-action"
              title="Previous (Shift+Enter)"
              aria-label="Previous match"
              onClick={() => void window.pano.browser.find(pane.uid, findQuery, false).then(setFindCounts)}
            >
              <ChevronUp size={12} strokeWidth={1.75} />
            </button>
            <button
              className="pane-action"
              title="Next (Enter)"
              aria-label="Next match"
              onClick={() => void window.pano.browser.find(pane.uid, findQuery, true).then(setFindCounts)}
            >
              <ChevronDown size={12} strokeWidth={1.75} />
            </button>
            <span
              className={`pane-search-missed${findCounts && findCounts.matches === 0 ? ' is-missed' : ''}`}
              aria-live="polite"
            >
              {findCounts ? `${findCounts.active}/${findCounts.matches}` : ''}
            </span>
            <button
              className="pane-action"
              title="Close (Escape)"
              aria-label="Close find"
              onClick={() => {
                setFinding(false)
                void window.pano.browser.find(pane.uid, '', true)
              }}
            >
              <X size={12} strokeWidth={1.75} />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <BrowserSurface pane={pane} />
    </div>
  )
}
