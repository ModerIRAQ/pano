/**
 * The application shell.
 *
 * Responsibilities, in order: bootstrap state from the main process, apply the
 * settings that are pure CSS (theme, geometry, scale) to the document root, wire
 * the push-event subscriptions once, and render the layers.
 *
 * Layer order matches paint order and is the whole design:
 *   1. wallpaper + ambient wash   (the room)
 *   2. pane canvas                (the furniture)
 *   3. title bar                  (the chrome, topmost so it is never occluded)
 *   4. agent capsule + flyouts    (the instrument panel, bottom-centre)
 *   5. toasts, spotlight, confirm (modal, always on top)
 */
import { Suspense, lazy, useEffect, useState } from 'react'
import { AnimatePresence } from 'motion/react'
import { useShallow } from 'zustand/react/shallow'
import { useStore } from '@renderer/state/store'
import { usePaneLayout } from './hooks/usePaneLayout'
import { useKeyboard } from './hooks/useKeyboard'
import { usePushEvents } from './hooks/usePushEvents'
import { WorkspaceCanvas } from './components/WorkspaceCanvas'
import { TitleBar } from './components/TitleBar'
import { AgentCapsule } from './components/AgentCapsule'
import { ConfirmDialog } from './components/ConfirmDialog'
import { UpdateToast } from './components/UpdateToast'
import { Toasts } from './components/Toasts'
import { BootSplash } from './components/BootSplash'

const FirstRunTour = lazy(() =>
  import('./components/FirstRunTour').then((m) => ({ default: m.FirstRunTour }))
)
const WhatsNewDialog = lazy(() =>
  import('./components/WhatsNewDialog').then((m) => ({ default: m.WhatsNewDialog }))
)
const WorkspaceRail = lazy(() =>
  import('./components/WorkspaceRail').then((m) => ({ default: m.WorkspaceRail }))
)
const WorkspaceCarousel = lazy(() =>
  import('./components/WorkspaceCarousel').then((m) => ({ default: m.WorkspaceCarousel }))
)
const Landing = lazy(() =>
  import('./components/Landing').then((m) => ({ default: m.Landing }))
)
const Spotlight = lazy(() =>
  import('./components/Spotlight').then((m) => ({ default: m.Spotlight }))
)
const AgentDial = lazy(() =>
  import('./components/AgentDial').then((m) => ({ default: m.AgentDial }))
)
const ToolMissingDialog = lazy(() =>
  import('./components/ToolMissingDialog').then((m) => ({ default: m.ToolMissingDialog }))
)
const RemoteWorkspaceDialog = lazy(() =>
  import('./components/RemoteWorkspaceDialog').then((m) => ({ default: m.RemoteWorkspaceDialog }))
)
const PortForwardDialog = lazy(() =>
  import('./components/PortForwardDialog').then((m) => ({ default: m.PortForwardDialog }))
)

/** The splash owns a brief opening beat even when boot is instant. */
const SPLASH_MIN_MS = 350

/** Keep lazy overlays unparsed until their first activation, then keep mounted for exit springs. */
function useLatched(active: boolean): boolean {
  const [latched, setLatched] = useState(active)
  useEffect(() => {
    if (active) setLatched(true)
  }, [active])
  return latched || active
}

export function App(): JSX.Element {
  const ready = useStore((s) => s.ready)
  const hasWorkspaces = useStore((s) => s.workspaces.length > 0)
  const settings = useStore(
    useShallow((s) => ({
      theme: s.settings.theme,
      blurEffect: s.settings.blurEffect,
      shadows: s.settings.shadows,
      highContrast: s.settings.highContrast,
      reduceMotion: s.settings.reduceMotion,
      toolCornerRadius: s.settings.toolCornerRadius,
      toolOpacity: s.settings.toolOpacity,
      gridPadding: s.settings.gridPadding,
      gridGap: s.settings.gridGap,
      uiScale: s.settings.uiScale,
      glassPanes: s.settings.glassPanes,
      systemBackdrop: s.settings.systemBackdrop,
      autoHideTitleBar: s.settings.autoHideTitleBar,
      railPinned: s.settings.railPinned
    }))
  )
  const systemBackdrop = useStore((s) => s.systemBackdrop)
  const nativeCaption = useStore((s) => s.nativeCaption)
  const isDev = useStore((s) => s.isDev)
  const railHidden = useStore((s) => s.railHidden)
  const flyout = useStore((s) => s.flyout)

  const mountSpotlight = useLatched(useStore((s) => s.spotlightOpen))
  const mountAgentDial = useLatched(useStore((s) => s.agentDialOpen))
  const mountRemoteDialog = useLatched(useStore((s) => Boolean(s.remoteDialog)))
  const mountPortForward = useLatched(useStore((s) => Boolean(s.portForwardDialog)))
  const mountCarousel = useLatched(useStore((s) => s.workspacePeek !== null))
  const mountToolMissing = useLatched(useStore((s) => Boolean(s.toolMissing)))

  usePaneLayout()
  useKeyboard()
  usePushEvents()

  useEffect(() => {
    // Kick off bootstrap exactly once: the splash is what is on screen while it
    // runs, and `ready` flipping is what takes the splash down.
    void useStore.getState().bootstrap()
  }, [])

  /*
   * The chord table lives in main (keymap.json) and arrives here: once on boot,
   * then as a push whenever any window changes it, so a rebinding in Settings
   * reaches the handler — and the help window — without a reload.
   */
  useEffect(() => {
    void window.pano.keymap.get().then((map) => useStore.getState().setKeymap(map))
    return window.pano.keymap.onChanged((map) => useStore.getState().setKeymap(map))
  }, [])

  /*
   * The splash is a scene, not a loading state: it plays for its minimum beat
   * (a fresh install boots in a fraction of that) and then dissolves into
   * whatever is underneath — the landing on a new machine, the workspace after.
   */
  const [splashMinDone, setSplashMinDone] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setSplashMinDone(true), SPLASH_MIN_MS)
    return () => window.clearTimeout(timer)
  }, [])
  const showSplash = !ready || !splashMinDone
  // The landing owns a machine with no workspaces: the first one is created by
  // the user's own first action, and main builds one lazily only when a pane
  // needs a home.
  const landing = ready && !hasWorkspaces

  /*
   * The OS shows the *page* title, not the BrowserWindow option, in Alt-Tab and
   * the taskbar — so the dev channel's name is set here. The title-bar badge
   * next to the mark says the same thing inside the window.
   */
  useEffect(() => {
    document.title = isDev ? 'Pano DEV' : 'Pano'
  }, [isDev])

  // Settings that are pure presentation live on the document root, so changing
  // one costs a style recalculation and zero React renders.
  useEffect(() => {
    const root = document.documentElement
    const appTheme = settings.highContrast ? 'contrast' : (settings.theme || 'obsidian')
    const blurEnabled = settings.blurEffect ?? true
    const shadowsEnabled = settings.shadows ?? true

    root.dataset.theme = appTheme
    root.dataset.blur = String(blurEnabled)
    root.dataset.shadows = String(shadowsEnabled)
    root.dataset.reduceMotion = String(settings.reduceMotion)
    root.style.setProperty('--pane-radius', `${settings.toolCornerRadius}px`)
    root.style.setProperty('--tool-opacity', String(settings.toolOpacity))
    root.style.setProperty('--grid-padding', `${settings.gridPadding}px`)
    root.style.setProperty('--grid-gap', `${settings.gridGap}px`)
    root.style.setProperty('--ui-scale', String(settings.uiScale))

    /*
     * The shell base is the only thing that depends on the OS material.
     *
     * Where Windows 11 paints Mica behind the window, a mostly-opaque base lets
     * the tint through while keeping text contrast; where it does not (Windows
     * 10 and earlier accept `setBackgroundMaterial` and render nothing), the
     * base has to be opaque or the whole app is see-through.
     */
    root.style.setProperty(
      '--shell-base',
      appTheme === 'light' ? '#e9edf3' : appTheme === 'carbon' ? '#000000' : 'rgb(5 6 11)'
    )

    document.body.dataset.theme = appTheme
    document.body.dataset.blur = String(blurEnabled)
    document.body.dataset.glass = String(settings.glassPanes)
    document.body.dataset.shadows = String(shadowsEnabled)
    document.body.dataset.nativeCaption = String(nativeCaption)
  }, [
    settings.theme,
    settings.blurEffect,
    settings.shadows,
    settings.highContrast,
    settings.reduceMotion,
    settings.toolCornerRadius,
    settings.toolOpacity,
    settings.gridPadding,
    settings.gridGap,
    settings.uiScale,
    settings.glassPanes,
    settings.systemBackdrop,
    systemBackdrop,
    nativeCaption
  ])

  /*
   * The title bar reservation exists exactly while the bar is *persistently*
   * shown — TitleBar's own `show` rule minus the hover reveal. Auto-hide
   * applies in every window mode now, so the setting alone decides: with it
   * on, the strip is released and the panes grow into it wherever the window
   * is; with it off, the bar is furniture and the strip is real.
   *
   * A hover reveal floats the bar *over* the panes rather than re-reserving
   * the strip: a pointer drifting near the top edge must not reflow — and
   * refit — every terminal on its way past.
   *
   * The body attribute carries the same boolean to CSS, where the rail centres
   * itself in the space the bar is not occupying (`--title-bar-reserve`).
   */
  const titleBarShown = !settings.autoHideTitleBar
  useEffect(() => {
    useStore.getState().setCanvas({ titleBarVisible: titleBarShown })
    document.body.dataset.titleBarShown = String(titleBarShown)
  }, [titleBarShown])

  useEffect(() => {
    void window.pano.win.state().then((state) => useStore.getState().setWindowState(state))
    return window.pano.win.onState((state) => useStore.getState().setWindowState(state))
  }, [])

  if (!ready) {
    return (
      <div className="app-shell">
        <AnimatePresence>{showSplash && <BootSplash key="splash" />}</AnimatePresence>
      </div>
    )
  }

  return (
    <div className="app-shell">
      <WorkspaceCanvas />
      {/*
        The rail is a child of the shell, not of the capsule. It docks to the
        window's left edge, so it must not be positioned inside the capsule's
        centred, transformed wrapper. A pinned rail renders independently of the
        flyout state — it is furniture, not a popover.
      */}
      <AnimatePresence>
        {/*
          The rail renders while its flyout is open, or while the pin preference
          says docked and it has not been hidden on purpose — `railHidden` is
          the capsule chip's transient toggle, so hiding a pinned rail keeps the
          preference and shows it docked again next time. The landing has no
          workspaces to list, so neither it nor the carousel render there.
        */}
        {!landing && (flyout === 'workspace' || (settings.railPinned && !railHidden)) && (
          <Suspense key="rail" fallback={null}>
            <WorkspaceRail />
          </Suspense>
        )}
      </AnimatePresence>
      {!landing && mountCarousel && (
        <Suspense fallback={null}>
          <WorkspaceCarousel />
        </Suspense>
      )}
      <TitleBar />
      {!landing && <AgentCapsule />}
      <AnimatePresence>
        {landing && (
          <Suspense key="landing" fallback={null}>
            <Landing />
          </Suspense>
        )}
      </AnimatePresence>
      <AnimatePresence>{showSplash && <BootSplash key="splash" />}</AnimatePresence>
      <Toasts />
      <UpdateToast />
      <ConfirmDialog />
      <Suspense fallback={null}>
        {mountSpotlight && <Spotlight />}
        {mountAgentDial && <AgentDial />}
        {mountToolMissing && <ToolMissingDialog />}
        {mountRemoteDialog && <RemoteWorkspaceDialog />}
        {mountPortForward && <PortForwardDialog />}
        <WhatsNewDialog />
        {/* The tour sits above everything, so the scrim covers the whole app. */}
        <FirstRunTour />
      </Suspense>
    </div>
  )
}
