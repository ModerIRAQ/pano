/**
 * The landing page — the first run's face.
 *
 * A fresh install has no workspaces, and that is the state this component
 * owns: instead of dropping the user into a grid over their profile folder,
 * the app opens on a welcome that asks for the first folder (or a plain pane)
 * and gets out of the way. Main creates the default workspace lazily — the
 * moment any pane is opened — so every path off this page (folder, terminal,
 * browser, a configured tool, Spotlight) works without this component knowing
 * how workspaces are made.
 *
 * The exit is an AnimatePresence fade-and-settle: the workspace canvas mounts
 * underneath while the landing leaves, so the first workspace arrives as a
 * crossfade rather than a swap.
 */
import { useCallback } from 'react'
import { motion } from 'motion/react'
import { Folder, Globe, Server, SquareTerminal } from 'lucide-react'
import { ToolGlyph } from './ToolIcon'
import { useStore } from '@renderer/state/store'
import { EASE } from '@renderer/motion/springs'
import { getThemeDefaultWallpaper, resolveWallpaperPreset } from '@renderer/assets/wallpapers'

const container = {
  animate: { transition: { staggerChildren: 0.07, delayChildren: 0.05 } }
}

const item = {
  initial: { opacity: 0, y: 18 },
  animate: { opacity: 1, y: 0, transition: { duration: 0.55, ease: EASE.out } }
}

export function Landing(): JSX.Element {
  const theme = useStore((s) => s.settings.theme)
  const bgPath = useStore((s) => s.settings.backgroundImagePath)
  const wallpaper = resolveWallpaperPreset(bgPath) ?? getThemeDefaultWallpaper(theme)
  const tools = useStore((s) => s.settings.tools).filter((t) => t.name.trim().length > 0)

  const chooseFolder = useCallback(async () => {
    const path = await window.pano.settings.pickFolder()
    if (!path) return
    await window.pano.workspaces.add(path)
  }, [])

  const openPane = useCallback(async (kind: 'Terminal' | 'Browser') => {
    await window.pano.panes.add({ kind })
  }, [])

  return (
    <motion.div
      className="landing"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1, transition: { duration: 0.3, ease: EASE.out } }}
      exit={{ opacity: 0, scale: 0.985, transition: { duration: 0.32, ease: EASE.standard } }}
    >
      <img className="landing-backdrop" src={wallpaper} alt="" draggable={false} decoding="async" />
      <span className="landing-scrim" aria-hidden />

      <motion.div className="landing-hero" variants={container} initial="initial" animate="animate">
        <motion.div className="landing-mark" variants={item} aria-hidden>
          <span />
          <span />
          <span />
          <span className="is-accent" />
        </motion.div>

        <motion.h1 className="landing-title" variants={item}>
          Start your first workspace
        </motion.h1>

        <motion.p className="landing-body" variants={item}>
          A workspace is a folder on your machine. Terminals and browsers live
          inside it as panes — and the AI agent works alongside you in them.
        </motion.p>

        <motion.div className="landing-actions" variants={item}>
          <button type="button" className="landing-primary" onClick={() => void chooseFolder()}>
            <Folder size={15} strokeWidth={2} />
            Choose a folder…
          </button>
          <span className="landing-or">or start with</span>
          <button type="button" className="landing-ghost" onClick={() => void openPane('Terminal')}>
            <SquareTerminal size={15} strokeWidth={1.75} />
            A terminal
          </button>
          <button type="button" className="landing-ghost" onClick={() => void openPane('Browser')}>
            <Globe size={15} strokeWidth={1.75} />
            A browser
          </button>
          <button
            type="button"
            className="landing-ghost"
            onClick={() => useStore.getState().openRemoteDialog({ step: 'pick' })}
          >
            <Server size={15} strokeWidth={1.75} />
            Connect to a server…
          </button>
        </motion.div>

        {tools.length > 0 && (
          <motion.div className="landing-tools" variants={item}>
            {tools.map((tool) => (
              <button
                key={tool.name}
                type="button"
                className="landing-tool"
                title={tool.command}
                onClick={() => void window.pano.panes.add({ kind: 'Terminal', toolName: tool.name })}
              >
                <ToolGlyph name={tool.name} command={tool.command} size={14} />
                <span>{tool.name}</span>
              </button>
            ))}
          </motion.div>
        )}

        <motion.div className="landing-keys" variants={item}>
          <span>
            <kbd>Ctrl</kbd>
            <kbd>T</kbd> terminal
          </span>
          <span>
            <kbd>Ctrl</kbd>
            <kbd>B</kbd> browser
          </span>
          <span>
            <kbd>Ctrl</kbd>
            <kbd>K</kbd> everything else
          </span>
        </motion.div>
      </motion.div>
    </motion.div>
  )
}
