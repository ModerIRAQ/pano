/**
 * The app's own title bar content, drawn inside the window's native caption.
 *
 * The window is *not* frameless: it uses `titleBarStyle: 'hidden'` with a
 * `titleBarOverlay`, so Windows keeps ownership of the caption and draws the
 * minimize/maximize/close buttons itself. That is deliberate — a truly frameless
 * window (`frame: false`) has no caption, and with it goes the system menu on
 * right-click, the Windows 11 Snap Layouts flyout on hovering maximize, and the
 * built-in window animations. So there are no window buttons here to duplicate.
 *
 * Moving the window is likewise native now: the bar carries
 * `-webkit-app-region: drag`, which hit-tests as `HTCAPTION`, so dragging, double
 * click to maximize and snap-on-drag are handled by Windows rather than by JS.
 *
 * The bar reveals on hover when `autoHideTitleBar` is on — in every window
 * mode, not just fullscreen. Auto-hide only hides this content; on Windows 11
 * the native caption buttons stay drawn by the OS until the window is genuinely
 * fullscreen, and on Windows 10 (no native caption) the renderer's own buttons
 * hide with the bar until it is revealed.
 *
 * A hover reveal floats *over* the panes; it never re-claims the strip. The
 * layout reservation follows this bar's persistent visibility (App.tsx derives
 * both from the same rule), so a pointer near the top edge cannot reflow — and
 * refit — every terminal on its way past.
 */
import { motion } from 'motion/react'
import { HelpCircle, Minus, Search, Settings, X } from 'lucide-react'
import { useStore } from '@renderer/state/store'
import { EASE } from '@renderer/motion/springs'

export function TitleBar(): JSX.Element {
  const autoHideTitleBar = useStore((s) => s.settings.autoHideTitleBar)
  const hovered = useStore((s) => s.titleBarHovered)
  const maximized = useStore((s) => s.maximized)
  const nativeCaption = useStore((s) => s.nativeCaption)
  const isDev = useStore((s) => s.isDev)
  const isProcessing = useStore((s) => s.isProcessing)

  /*
   * Auto-hide applies in every window mode — fullscreen, maximized, windowed.
   *
   * The setting means "get the bar out of the way", and the way back is the
   * hover strip along the top edge (WorkspaceCanvas owns it, with hysteresis:
   * 14px reveals, 48px keeps it open). It used to be fullscreen-only, which
   * left a windowed Pano permanently wearing a bar the user had asked to lose.
   *
   * Two consequences of hiding in windowed mode, both inherent to the gesture:
   * the drag region goes with the bar, so moving the window starts with a
   * hover; and where Windows 10 draws no native caption (`nativeCaption`
   * false), the renderer's own minimize/maximize/close buttons hide with it
   * until the bar is revealed.
   */
  const show = !autoHideTitleBar ? true : hovered

  return (
    <>
      {/* Always-on grab edge: see the `.title-drag-strip` note in components.css. */}
      <div className="title-drag-strip" aria-hidden />
      <motion.header
        className={`title-bar${show ? '' : ' is-hidden'}`}
        aria-hidden={!show}
        initial={false}
        animate={{
          opacity: show ? 1 : 0,
          y: show ? 0 : -40
        }}
        transition={{ duration: 0.2, ease: EASE.out }}
        style={{ pointerEvents: show ? 'auto' : 'none' }}
      >
      <button
        className="icon-btn title-btn title-gear"
        title="Settings"
        aria-label="Open the Pano settings window"
        onClick={() => window.pano.app.command('open-settings')}
      >
        <Settings size={17} strokeWidth={1.75} />
      </button>
      <button
        className="icon-btn title-btn title-gear"
        title="Keyboard help"
        aria-label="Open the keyboard help window"
        onClick={() => window.pano.app.command('open-help')}
      >
        <HelpCircle size={16} strokeWidth={1.75} />
      </button>

      <div className="title-brand">
        <span
          className={`title-mark${isProcessing ? ' is-working' : ''}`}
          title={isProcessing ? 'The agent is working' : undefined}
          aria-hidden
        />
        <span>Pano</span>
        <span className="title-beta" title="Beta build">
          BETA
        </span>
        {isDev && (
          <span className="title-dev" title="Development build — separate profile from the installed Pano">
            DEV
          </span>
        )}
      </div>

      <div className="title-right">
        <button
          className="icon-btn title-btn"
          title="Spotlight (Ctrl+K)"
          aria-label="Open Spotlight"
          onClick={() => useStore.getState().setSpotlight(true)}
        >
          <Search size={16} strokeWidth={1.75} />
        </button>

        {/*
          Only where Windows will not draw them itself. On Windows 11 the caption
          buttons come from `titleBarOverlay` and drawing our own would put two sets
          on screen; on Windows 10 the overlay is ignored, so without these the window
          has no minimize, maximize or close at all.
        */}
        {!nativeCaption && (
          <>
            <span className="title-sep" aria-hidden />
            <button
              className="icon-btn title-btn"
              title="Minimize"
              aria-label="Minimize"
              onClick={() => window.pano.win.minimize()}
            >
              <Minus size={12} strokeWidth={1.75} />
            </button>
            <button
              className="icon-btn title-btn"
              title={maximized ? 'Restore' : 'Maximize'}
              aria-label={maximized ? 'Restore' : 'Maximize'}
              onClick={() => window.pano.win.toggleMaximize()}
            >
              {maximized ? <RestoreGlyph /> : <MaximizeGlyph />}
            </button>
            <button
              className="icon-btn title-btn is-close"
              title="Close"
              aria-label="Close Pano"
              onClick={() => window.pano.win.close()}
            >
              <X size={12} strokeWidth={1.75} />
            </button>
          </>
        )}
      </div>
      </motion.header>
    </>
  )
}

function MaximizeGlyph(): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5">
      <rect x="3.5" y="3.5" width="9" height="9" rx="1.5" />
    </svg>
  )
}

function RestoreGlyph(): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5">
      <rect x="3.5" y="5.5" width="7" height="7" rx="1.4" />
      <path d="M5.5 5.5v-1a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-1" />
    </svg>
  )
}

