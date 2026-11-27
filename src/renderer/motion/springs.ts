/**
 * The motion vocabulary.
 *
 * Every animation in Pano picks from this file, which is what makes the app feel
 * like one thing rather than a pile of transitions. Three rules:
 *
 *  1. **Arrivals decelerate, departures accelerate.** A pane that eases out as it
 *     appears and eases in as it leaves reads as two different objects moving.
 *  2. **Position and size use springs, colour and opacity use durations.**
 *     Springs handle interruption (a second layout change mid-flight blends),
 *     durations handle the "just finish it" cases where a spring would wobble.
 *  3. **Reduce-motion collapses springs to a near-instant tween** rather than
 *     removing the animation, so state changes stay legible.
 */
import { useReducedMotion } from 'motion/react'
import type { Transition } from 'motion/react'

export const EASE = {
  /** Decelerate hard. Arrivals, popovers, anything entering the screen. */
  out: [0.16, 1, 0.3, 1],
  /** Accelerate. Exits and dismissals. */
  in: [0.5, 0, 0.75, 0],
  /** Symmetric. Colour and opacity crossfades. */
  standard: [0.2, 0, 0, 1],
  /** Slight overshoot. Toggles, chips, small confirmations. */
  spring: [0.34, 1.56, 0.64, 1]
} as const

/** Pane placement: a fast, critically-damped spring with zero overshoot (~120ms settle). */
export const LAYOUT_SPRING: Transition = {
  type: 'spring',
  stiffness: 760,
  damping: 48,
  mass: 0.7,
  restDelta: 0.5
}

/**
 * Effectively-instant glide for reduced motion: same code path, no visible
 * travel. Shared by everything that must stay in sync with the pane glide —
 * a surface that snapped to instant while the panes glided would read as a pop.
 */
export const REDUCED_GLIDE: Transition = { stiffness: 3000, damping: 160 }

/** Crisp layout transition: rapid, smooth deceleration without spring overshoot or oscillation. */
export const CRISP_LAYOUT: Transition = {
  duration: 0.22,
  ease: EASE.out
}

/**
 * Pane spawn.
 *
 * Deliberately *softer* than `LAYOUT_SPRING`, and the only pane transition allowed
 * a visible overshoot. A new pane has no prior position to interpolate from, so
 * the spring has nothing to preserve and can spend its energy on a small
 * overshoot — which is what makes a pane read as "materialising" rather than
 * "fading in". Placement, by contrast, must land exactly on its slot, so it
 * stays critically damped.
 */
export const SPAWN_SPRING: Transition = {
  type: 'spring',
  stiffness: 380,
  damping: 28,
  mass: 0.9,
  restDelta: 0.15
}

/** A pane closing: quick and accelerating, so it never holds up the grid. */
export const PANE_EXIT: Transition = {
  duration: 0.16,
  ease: EASE.in
}

/** Content fading up behind a spawning shell. */
export const PANE_CONTENT: Transition = {
  duration: 0.3,
  ease: EASE.out
}

/**
 * The shell's own fade.
 *
 * A duration, not a spring, and *not* the same as the spawn spring's scale: an
 * opacity spring has no overshoot to model, and letting one overshoot reads as a
 * flicker rather than a settle.
 */
export const PANE_FADE: Transition = {
  duration: 0.24,
  ease: EASE.out
}

/** The expanding edge bloom on a spawning pane. */
export const PANE_BLOOM: Transition = {
  duration: 0.66,
  ease: EASE.standard
}

/**
 * Stagger between panes that appear in the same gesture.
 *
 * 34 ms, capped at five steps: enough that the group reads as one wave rather
 * than a block, small enough that a full eight-pane restore still finishes inside
 * a third of a second.
 */
export const SPAWN_STAGGER = 0.034

/** Ultra-crisp lift spring used when grabbing or releasing a dragged pane. */
export const DRAG_SPRING: Transition = {
  type: 'spring',
  stiffness: 1100,
  damping: 62,
  mass: 0.5,
  restDelta: 0.5
}

/**
 * Flyouts anchored to the agent capsule.
 *
 * Not the capsule's own show/hide slide: that must land together with the pane
 * resize it triggers, so it rides `LAYOUT_SPRING` (see AgentCapsule).
 */
export const POPOVER_SPRING: Transition = {
  type: 'spring',
  stiffness: 520,
  damping: 38,
  mass: 0.9,
  restDelta: 0.2
}

/** Entrance scale+fade. */
export const ENTER = {
  initial: { opacity: 0, scale: 0.94 },
  animate: { opacity: 1, scale: 1 },
  exit: { opacity: 0, scale: 0.96 },
  transition: { duration: 0.24, ease: EASE.out }
}

/**
 * Shared enter/exit for popovers anchored to the agent capsule.
 *
 * Motion's `Variants` type nests `transition` inside the variant it applies to,
 * not as a sibling of `initial`/`animate`/`exit` — hence the shape here.
 */
export const POPOVER_ENTER = {
  initial: { opacity: 0, y: 10, scale: 0.97 },
  animate: { opacity: 1, y: 0, scale: 1, transition: POPOVER_SPRING },
  exit: { opacity: 0, y: 6, scale: 0.98, transition: { duration: 0.14, ease: EASE.in } }
}

/** Row stagger for the Spotlight list — 18 ms apart, under the 100 ms total
 *  after which a stagger stops reading as "one gesture". */
export const STAGGER = {
  animate: { transition: { staggerChildren: 0.018, delayChildren: 0.02 } }
}

export const ROW = {
  initial: { opacity: 0, y: 6 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: -4 },
  transition: { duration: 0.2, ease: EASE.out }
}

/** Returns the spring the user can actually live with. */
export function useLayoutTransition(): Transition {
  const reduced = useReducedMotion()
  if (reduced) return { duration: 0.001 }
  return LAYOUT_SPRING
}

export function usePopoverTransition(): Transition {
  const reduced = useReducedMotion()
  if (reduced) return { duration: 0.001 }
  return POPOVER_SPRING
}

/**
 * True when animation should be suppressed: either the OS says so, or the user
 * turned it off in Settings. Components read this instead of calling
 * `useReducedMotion` directly so there is a single source of truth.
 */
export function useMotionEnabled(settingDisabled: boolean): boolean {
  const osReduced = useReducedMotion()
  return !osReduced && !settingDisabled
}
