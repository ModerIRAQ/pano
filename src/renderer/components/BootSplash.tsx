/**
 * The launch splash.
 *
 * A scene, not a loading spinner. The choreography, in order: the wallpaper
 * is already in the bundle and dim behind a scrim (the room, warm before any
 * state arrives); four glass panes — the product's own motif — fly in from
 * the corners and settle into a grid; the rounded frame *draws itself* around
 * them like a pen stroke (an SVG `pathLength` animation rather than a fade,
 * because "drawing" reads as intent while a fade reads as decoration); a sheen
 * sweeps the assembled motif once; the wordmark tracks in; and the accent tile
 * then breathes, quietly, for as long as boot lasts — the splash is never a
 * dead image at any point of a slow or a fast start.
 *
 * An honest loading bar: a looping shimmer, not a fake completion — boot time
 * is not known to it, so nothing in here pretends.
 *
 * The splash overlays the real shell rather than replacing it, so the exit is
 * a crossfade into whatever is underneath (the landing on a new machine, the
 * workspace after). Minimum display time is owned by `App` (`SPLASH_MIN_MS`).
 */
import { motion, useReducedMotion } from 'motion/react'
import { EASE } from '@renderer/motion/springs'
import { useStore } from '@renderer/state/store'
import { getThemeDefaultWallpaper, resolveWallpaperPreset } from '@renderer/assets/wallpapers'

/** Each tile's entrance: from a corner of the room, slightly rotated. */
const TILES = [
  { x: -130, y: -96, r: -16 },
  { x: 138, y: -78, r: 11 },
  { x: -118, y: 108, r: 13 },
  { x: 126, y: 116, r: -10 }
]

/** When the tiles have landed and the frame may start drawing. */
const FRAME_DELAY = 0.42

export function BootSplash(): JSX.Element {
  const theme = useStore((s) => s.settings.theme)
  const bgPath = useStore((s) => s.settings.backgroundImagePath)
  const wallpaper = resolveWallpaperPreset(bgPath) ?? getThemeDefaultWallpaper(theme)
  const reduced = useReducedMotion()
  const spring = { type: 'spring', stiffness: 300, damping: 26, mass: 0.9 } as const
  const off = { duration: 0.001 }

  return (
    <motion.div
      className="boot-splash"
      initial={{ opacity: 1 }}
      exit={{ opacity: 0, scale: 1.06, filter: 'blur(10px)' }}
      transition={{ duration: 0.45, ease: EASE.standard }}
      role="status"
      aria-label="Pano is starting"
    >
      <img className="boot-backdrop" src={wallpaper} alt="" draggable={false} />
      <span className="boot-scrim" aria-hidden />

      <div className="boot-stage">
        <div className="boot-panes" aria-hidden>
          {TILES.map((tile, index) => (
            <motion.span
              key={index}
              className={`boot-pane${index === 3 ? ' is-accent' : ''}`}
              initial={reduced ? false : { opacity: 0, x: tile.x, y: tile.y, rotate: tile.r, scale: 0.6 }}
              animate={{ opacity: 1, x: 0, y: 0, rotate: 0, scale: 1 }}
              transition={reduced ? off : { ...spring, delay: 0.06 + index * 0.09 }}
            >
              {index === 3 && !reduced && (
                /*
                  The breathing heart: the accent tile's own light, looping for
                  as long as boot lasts — the splash's "still starting" pulse.
                  Its parent is position relative (the grid), so this overlay
                  needs no absolute anchor math; it is a transform/opacity loop
                  and re-rasterises nothing.
                */
                <motion.span
                  className="boot-heart"
                  animate={{ scale: [1, 1.07, 1], opacity: [0.35, 0.9, 0.35] }}
                  transition={{ duration: 1.9, ease: 'easeInOut', repeat: Infinity, delay: 1.05 }}
                />
              )}
            </motion.span>
          ))}

          {/*
            The frame draws itself once the tiles have landed. `pathLength`
            itself animates (1.5 → 0 → 1 reads wrong; start at 0 directly), and
            the draw is linear-ish: a springy stroke overshoots its own corners
            and reads as wobble, not polish.
          */}
          {!reduced && (
            <svg className="boot-frame" viewBox="0 0 122 122" aria-hidden>
              <motion.rect
                x="1.25"
                y="1.25"
                width="119.5"
                height="119.5"
                rx="21"
                fill="none"
                stroke="var(--accent)"
                strokeWidth="1.5"
                initial={{ pathLength: 0, opacity: 0 }}
                animate={{ pathLength: 1, opacity: 0.9 }}
                transition={{
                  pathLength: { duration: 0.55, delay: FRAME_DELAY, ease: 'easeInOut' },
                  opacity: { duration: 0.12, delay: FRAME_DELAY }
                }}
              />
            </svg>
          )}
          {reduced && <span className="boot-ring" aria-hidden />}

          {/*
            One sheen across the assembled motif. A CSS keyframe (not a motion
            value) because it is a one-shot at a fixed offset; reduce-motion
            turns it off in the stylesheet.
          */}
          <span className="boot-sheen" aria-hidden />
        </div>

        <motion.div
          className="boot-wordmark"
          initial={reduced ? false : { opacity: 0, y: 16, letterSpacing: '0.62em' }}
          animate={{ opacity: 1, y: 0, letterSpacing: '0.34em' }}
          transition={reduced ? off : { duration: 0.6, delay: 0.5, ease: EASE.out }}
        >
          PANO
        </motion.div>

        <motion.div
          className="boot-tagline"
          initial={reduced ? false : { opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={reduced ? off : { duration: 0.5, delay: 0.74, ease: EASE.out }}
        >
          Your desktop, arranged.
        </motion.div>

        <div className="boot-bar" aria-hidden>
          <span className="boot-bar-shimmer" />
        </div>

        {/*
          The accent tile breathes for as long as boot lasts. A transform-only
          pulse (scale), so it is a compositor loop and costs nothing — and it
          is the splash's heart: a machine still starting shows it alive.
        */}
        {!reduced && (
          <motion.span
            className="boot-accent-heart"
            aria-hidden
            style={{ scale: 1 }}
            animate={{ scale: [1, 1.05, 1], opacity: [0.92, 1, 0.92] }}
            transition={{ duration: 1.9, ease: 'easeInOut', repeat: Infinity, delay: 1.1 }}
          />
        )}
      </div>
    </motion.div>
  )
}
