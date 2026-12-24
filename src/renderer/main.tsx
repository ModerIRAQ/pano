/**
 * Renderer entry point.
 *
 * One bundle serves both windows. The settings window is opened with
 * `?window=settings`, and this module picks the tree. Two HTML files would
 * double the bundle for no benefit; a single branch costs one `if`.
 */
import { StrictMode, Suspense, useEffect, lazy } from 'react'
import { createRoot } from 'react-dom/client'
import { useSettingsStore } from './state/settingsStore'
import { useStore } from './state/store'
import './styles/base.css'
import './styles/components.css'
import './styles/settings.css'

const App = lazy(() => import('./App').then((m) => ({ default: m.App })))
const Settings = lazy(() => import('./settings/Settings').then((m) => ({ default: m.Settings })))
const HelpWindow = lazy(() => import('./components/HelpWindow').then((m) => ({ default: m.HelpWindow })))

const ROUTE = new URLSearchParams(window.location.search).get('window')
const IS_SETTINGS = ROUTE === 'settings'
const IS_HELP = ROUTE === 'help'

const container = document.getElementById('root')
if (!container) throw new Error('Pano: #root is missing from index.html')

createRoot(container).render(
  <StrictMode>
    <Suspense fallback={null}>
      {IS_SETTINGS ? <SettingsRoot /> : IS_HELP ? <HelpRoot /> : <App />}
    </Suspense>
  </StrictMode>
)

function SettingsRoot(): JSX.Element {
  useChildChrome()
  return <Settings />
}

/**
 * The help window's root: the same chrome as Settings (theme, blur, scale) so
 * all three windows agree about the room, plus the settings load the theme
 * needs. The keymap itself is subscribed inside HelpWindow.
 */
function HelpRoot(): JSX.Element {
  useChildChrome()
  return <HelpWindow />
}

function useChildChrome(): void {
  const settings = useSettingsStore((s) => s.settings)

  useEffect(() => {
    void useSettingsStore.getState().load()
  }, [])

  useEffect(() => {
    const offSettings = window.pano.settings.onChange((next) =>
      useSettingsStore.setState({ settings: next })
    )
    const offStatus = window.pano.update.onStatus((status) =>
      useSettingsStore.setState({ updateStatus: status })
    )
    const offKeymap = window.pano.keymap.onChanged((map) => useStore.getState().setKeymap(map))
    void window.pano.keymap.get().then((map) => useStore.getState().setKeymap(map))
    return () => {
      offSettings()
      offStatus()
      offKeymap()
    }
  }, [])

  // Presentation settings apply here too — otherwise the windows would
  // disagree about the theme the instant you change it.
  useEffect(() => {
    const root = document.documentElement
    const appTheme = settings.highContrast ? 'contrast' : (settings.theme || 'obsidian')
    const blurEnabled = settings.blurEffect ?? true
    const shadowsEnabled = settings.shadows ?? true
    const light = appTheme === 'light'

    root.dataset.theme = appTheme
    root.dataset.blur = String(blurEnabled)
    root.dataset.shadows = String(shadowsEnabled)
    root.dataset.reduceMotion = String(settings.reduceMotion)
    document.body.dataset.theme = appTheme
    document.body.dataset.blur = String(blurEnabled)
    document.body.dataset.glass = 'true'
    document.body.dataset.shadows = String(shadowsEnabled)
    root.style.setProperty('--pane-radius', `${settings.toolCornerRadius}px`)
    root.style.setProperty('--ui-scale', String(settings.uiScale))
    root.style.setProperty(
      '--shell-base',
      light ? 'rgb(248 250 252 / 0.94)' : appTheme === 'carbon' ? 'rgb(8 8 8 / 0.96)' : 'rgb(10 13 24 / 0.94)'
    )
  }, [
    settings.theme,
    settings.blurEffect,
    settings.shadows,
    settings.highContrast,
    settings.reduceMotion,
    settings.toolCornerRadius,
    settings.uiScale
  ])
}
