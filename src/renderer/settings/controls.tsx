/**
 * Settings controls.
 *
 * The rebuilt Settings window's vocabulary, in one file so every row in every
 * section is the same object with the same motion. Two rules:
 *
 *  1. **Controls are compact; rows carry the words.** A switch or a select sits
 *     at the trailing edge of a `SettingRow`; only sliders get their own
 *     full-width layout, because a 40px track between a label and a chevron is
 *     a control nobody can aim.
 *  2. **Native elements underneath.** The switch is a button with
 *     `role="switch"`, sliders are real `input[type=range]`, selects are real
 *     `<select>` — the glass is paint, not mechanism. Screen readers, keyboard
 *     and Windows' own high-contrast handling all still work.
 */
import { useId, useEffect, useState, type ReactNode } from 'react'
import { motion } from 'motion/react'
import { ChevronDown, RotateCcw } from 'lucide-react'
import { useMotionEnabled } from '@renderer/motion/springs'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { useStore } from '@renderer/state/store'
import { actionLabel, comboFromEvent, findConflict, formatCombo, isBindable } from '@shared/keymap'
import { defaultAppSettings, type AppSettings } from '@shared/types'

/** Factory values, read once: the reset chip compares against these. */
const DEFAULTS = defaultAppSettings()

function sameValue(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b)
}

/**
 * A quiet "back to factory" chip.
 *
 * Rendered by any row or slider that names its settings key, and only while
 * the live value differs from the default — a settings window full of always
 * visible reset buttons is noise; one that produces a chip the moment you
 * wander off the default is a way home.
 */
export function ResetChip({ resetKey }: { resetKey: keyof AppSettings }): JSX.Element | null {
  const value = useSettingsStore((s) => s.settings[resetKey])
  const patch = useSettingsStore((s) => s.patch)
  if (sameValue(value, DEFAULTS[resetKey])) return null
  return (
    <button
      type="button"
      className="stg-reset"
      title="Reset to default"
      aria-label={`Reset to default`}
      onClick={() => void patch({ [resetKey]: DEFAULTS[resetKey] } as Partial<AppSettings>)}
    >
      <RotateCcw size={11} strokeWidth={1.75} />
    </button>
  )
}

// ---------------------------------------------------------------------------
// layout
// ---------------------------------------------------------------------------

export function SettingRow({
  title,
  description,
  control,
  htmlId,
  resetKey
}: {
  title: string
  description?: string
  control: ReactNode
  htmlId?: string
  /** Settings key; shows a reset chip while the value differs from default. */
  resetKey?: keyof AppSettings
}): JSX.Element {
  return (
    <div className="stg-row" id={htmlId}>
      <div className="stg-row-text">
        <span className="stg-row-title">{title}</span>
        {description && <span className="stg-row-desc">{description}</span>}
      </div>
      <div className="stg-row-control">
        {resetKey && <ResetChip resetKey={resetKey} />}
        {control}
      </div>
    </div>
  )
}

export function GroupCard({
  icon,
  title,
  description,
  children,
  blockId,
  pulse,
  index = 0
}: {
  icon?: ReactNode
  title: string
  description?: string
  children: ReactNode
  blockId?: string
  /** One-shot highlight after a search result jumps here. */
  pulse?: boolean
  /** Position in the column; drives the entrance stagger. */
  index?: number
}): JSX.Element {
  const motionEnabled = useMotionEnabled(useSettingsStore((s) => s.settings.reduceMotion))
  return (
    <motion.section
      className={`stg-panel${pulse ? ' is-pulsed' : ''}`}
      id={blockId}
      aria-label={title}
      initial={motionEnabled ? { opacity: 0, y: 12 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={
        motionEnabled
          ? { type: 'spring', stiffness: 380, damping: 36, delay: Math.min(index, 6) * 0.035 }
          : { duration: 0.001 }
      }
    >
      <header className="stg-panel-head">
        {icon && <span className="stg-panel-icon" aria-hidden>{icon}</span>}
        <span className="stg-panel-title">{title}</span>
        {description && <span className="stg-panel-desc">{description}</span>}
      </header>
      <div className="stg-panel-body">{children}</div>
    </motion.section>
  )
}

export function SubHeader({ children }: { children: ReactNode }): JSX.Element {
  return <div className="stg-sub">{children}</div>
}

/**
 * A stacked label/help/control block, for editors where the control is as wide
 * as the column (text fields, textareas, the model picker). Rows keep the
 * trailing-control layout; this is its full-width sibling.
 */
export function Field({
  label,
  help,
  children
}: {
  label: string
  help?: string
  children: ReactNode
}): JSX.Element {
  return (
    <div className="stg-field-stack">
      <span className="stg-row-title">{label}</span>
      {help && <span className="stg-row-desc">{help}</span>}
      <div className="stg-field-control">{children}</div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// controls
// ---------------------------------------------------------------------------

export function Switch({
  checked,
  onChange,
  label,
  disabled
}: {
  checked: boolean
  onChange: (next: boolean) => void
  label: string
  disabled?: boolean
}): JSX.Element {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={`stg-switch${checked ? ' is-on' : ''}${disabled ? ' is-disabled' : ''}`}
      onClick={() => onChange(!checked)}
    >
      <motion.span
        className="stg-switch-knob"
        animate={{ x: checked ? 20 : 2 }}
        transition={{ type: 'spring', stiffness: 560, damping: 34 }}
      />
    </button>
  )
}

export function Slider({
  label,
  help,
  value,
  min,
  max,
  step,
  format,
  onChange,
  resetKey
}: {
  label: string
  help?: string
  value: number
  min: number
  max: number
  step: number
  format: (value: number) => string
  onChange: (next: number) => void
  resetKey?: keyof AppSettings
}): JSX.Element {
  const fill = `${Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100))}%`
  return (
    <div className="stg-slider">
      <div className="stg-slider-head">
        <span className="stg-row-title">{label}</span>
        <span className="stg-slider-value">
          {format(value)}
          {resetKey && <ResetChip resetKey={resetKey} />}
        </span>
      </div>
      {help && <span className="stg-row-desc">{help}</span>}
      <input
        type="range"
        aria-label={label}
        value={value}
        min={min}
        max={max}
        step={step}
        style={{ ['--fill' as string]: fill }}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  )
}

export function Stepper({
  label,
  value,
  min,
  max,
  onChange
}: {
  label: string
  value: number
  min: number
  max: number
  onChange: (next: number) => void
}): JSX.Element {
  return (
    <div className="stg-stepper" role="group" aria-label={label}>
      <button
        type="button"
        className="stg-step-btn"
        aria-label={`One less: ${label}`}
        disabled={value <= min}
        onClick={() => onChange(Math.max(min, value - 1))}
      >
        −
      </button>
      <span className="stg-step-value" aria-live="polite">
        {value}
      </span>
      <button
        type="button"
        className="stg-step-btn"
        aria-label={`One more: ${label}`}
        disabled={value >= max}
        onClick={() => onChange(Math.min(max, value + 1))}
      >
        +
      </button>
    </div>
  )
}

export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange
}: {
  label: string
  value: T
  options: { value: T; label: string }[]
  onChange: (next: T) => void
}): JSX.Element {
  const groupId = useId()
  return (
    <div className="stg-segmented" role="radiogroup" aria-label={label}>
      {options.map((option) => {
        const active = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            className={`stg-segment${active ? ' is-active' : ''}`}
            onClick={() => onChange(option.value)}
          >
            {active && (
              <motion.span
                layoutId={`stg-segment-${groupId}`}
                className="stg-segment-fill"
                transition={{ type: 'spring', stiffness: 520, damping: 38 }}
              />
            )}
            <span className="stg-segment-label">{option.label}</span>
          </button>
        )
      })}
    </div>
  )
}

export function Select({
  label,
  value,
  options,
  onChange,
  help
}: {
  label: string
  value: string
  options: { value: string; label: string }[]
  onChange: (next: string) => void
  help?: string
}): JSX.Element {
  return (
    <div className="stg-field">
      <SettingRow
        title={label}
        description={help}
        control={
          <span className="stg-select-wrap">
            <select className="field" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
              {options.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <ChevronDown size={13} strokeWidth={1.75} aria-hidden />
          </span>
        }
      />
    </div>
  )
}

/** A quiet keyboard chip, for hints like the Ctrl+Tab note. */
export function Kbd({ children }: { children: ReactNode }): JSX.Element {
  return <kbd className="stg-kbd">{children}</kbd>
}

/**
 * The chord recorder: click, press the chord you want, done.
 *
 * Recording happens on a window keydown in the capture phase with
 * `preventDefault`, so the chord being recorded never fires the action it is
 * about to become — pressing Ctrl+T while rebinding Ctrl+T must not mint a
 * terminal. A chord another action already owns is refused with the owner's
 * name, because silently stealing it would leave two actions on one key and
 * the help window unable to tell the truth. Escape cancels; the chip beside
 * the recorder drops a custom chord back to factory.
 */
export function KeybindRecorder({
  actionId,
  combo,
  defaultCombo,
  onSet
}: {
  actionId: string
  /** The live chord, or null when the action is unbound. */
  combo: string | null
  defaultCombo?: string
  onSet: (combo: string | null) => void
}): JSX.Element {
  const keymap = useStore((s) => s.keymap)
  const [recording, setRecording] = useState(false)
  const [conflict, setConflict] = useState<string | null>(null)

  useEffect(() => {
    if (!recording) return
    const onKey = (event: KeyboardEvent): void => {
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') {
        setRecording(false)
        setConflict(null)
        return
      }
      const next = comboFromEvent(event)
      if (!next) return
      /*
       * Refuse a chord the whole app cannot safely carry. A bare letter would
       * fire on every press of it — Spotlight's query, a field's text and the
       * shell would all lose that key — so it never becomes a binding; Shift
       * alone is how a person types a capital. The hint reuses the conflict
       * line: same place, same colour, same "this press did not take" meaning.
       */
      if (!isBindable(next)) {
        setConflict('Needs Ctrl, Alt, Win or F1–F12')
        return
      }
      const ownerId = findConflict(keymap, next, actionId)
      if (ownerId) {
        setConflict(`Already: ${actionLabel(ownerId)}`)
        return
      }
      setConflict(null)
      setRecording(false)
      onSet(next)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [recording, keymap, actionId, onSet])

  return (
    <span className="stg-keybind">
      <button
        type="button"
        className={`stg-keybind-btn${recording ? ' is-recording' : ''}`}
        aria-label={recording ? 'Press a new key combination' : `Change key combination, currently ${formatCombo(combo ?? defaultCombo ?? '')}`}
        onClick={() => {
          setConflict(null)
          setRecording((r) => !r)
        }}
      >
        {recording ? 'Press keys…' : combo || defaultCombo ? formatCombo(combo ?? defaultCombo ?? '') : 'Not bound'}
      </button>
      {combo && combo !== defaultCombo && (
        <button
          type="button"
          className="stg-reset"
          title="Reset to default"
          aria-label="Reset to default"
          onClick={() => onSet(null)}
        >
          <RotateCcw size={11} strokeWidth={1.75} />
        </button>
      )}
      {conflict && <span className="stg-keybind-conflict">{conflict}</span>}
    </span>
  )
}

// ---------------------------------------------------------------------------
// previews
// ---------------------------------------------------------------------------

/**
 * The app theme as a miniature of itself: the room's wash over its base, an
 * accent dot and two hairlines of "content". A theme is a visual decision, so
 * the picker shows the rooms instead of three labels in a segmented control.
 */
const APP_THEME_PREVIEWS: Array<{
  value: AppSettings['theme']
  label: string
  base: string
  wash: string
  accent: string
}> = [
  { value: 'obsidian', label: 'Smoked Obsidian', base: '#0b0f1d', wash: 'rgb(124 140 255 / 0.4)', accent: '#39d08f' },
  { value: 'crystal', label: 'Frosted Crystal', base: '#0c1634', wash: 'rgb(127 220 255 / 0.45)', accent: '#7fdcff' },
  { value: 'prismatic', label: 'Prismatic', base: '#150f33', wash: 'rgb(167 139 250 / 0.45)', accent: '#ff7ad9' },
  { value: 'light', label: 'Daylight', base: '#eef1f6', wash: 'rgb(16 185 129 / 0.3)', accent: '#0e9f6e' }
]

export function AppThemePicker({
  value,
  onChange
}: {
  value: AppSettings['theme']
  onChange: (next: AppSettings['theme']) => void
}): JSX.Element {
  return (
    <div className="stg-appthemes" role="radiogroup" aria-label="Theme">
      {APP_THEME_PREVIEWS.map((preview) => {
        const selected = preview.value === value
        return (
          <button
            key={preview.value}
            type="button"
            role="radio"
            aria-checked={selected}
            className={`stg-apptheme${selected ? ' is-selected' : ''}`}
            onClick={() => onChange(preview.value)}
          >
            <span
              className="stg-apptheme-preview"
              style={{ background: `radial-gradient(95% 85% at 18% 0%, ${preview.wash}, transparent 72%), ${preview.base}` }}
            >
              <span className="stg-apptheme-dot" style={{ background: preview.accent }} />
              <span className="stg-apptheme-line" />
              <span className="stg-apptheme-line is-short" />
            </span>
            <span className="stg-apptheme-name">{preview.label}</span>
          </button>
        )
      })}
    </div>
  )
}

/**
 * A tiny pane, painted with the live corner radius and opacity.
 *
 * This is the Appearance section's trick: the controls change the settings
 * window's own chrome already (radius, scale, backdrop), and this ghost shows
 * the *pane* effect specifically, which no amount of changing the window itself
 * would demonstrate.
 */
export function GhostPane({ radius, opacity }: { radius: number; opacity: number }): JSX.Element {
  return (
    <div className="stg-ghost" aria-hidden>
      <div className="stg-ghost-pane" style={{ borderRadius: Math.max(0, radius), opacity }}>
        <div className="stg-ghost-head" />
        <div className="stg-ghost-line" style={{ width: '74%' }} />
        <div className="stg-ghost-line" style={{ width: '48%' }} />
        <div className="stg-ghost-line is-accent" style={{ width: '60%' }} />
      </div>
      <span className="stg-ghost-caption">Pane preview</span>
    </div>
  )
}

/** A terminal theme as the thing itself: its actual colours, small. */
export function ThemeSwatch({
  name,
  background,
  foreground,
  signal,
  selected,
  onSelect
}: {
  name: string
  background: string
  foreground: string
  signal: string
  selected: boolean
  onSelect: () => void
}): JSX.Element {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      className={`stg-swatch${selected ? ' is-selected' : ''}`}
      onClick={onSelect}
    >
      <span className="stg-swatch-screen" style={{ background }}>
        <span className="stg-swatch-prompt" style={{ background: foreground }} />
        <span className="stg-swatch-line" style={{ background: foreground }} />
        <span className="stg-swatch-line is-short" style={{ background: signal }} />
      </span>
      <span className="stg-swatch-name">{name}</span>
    </button>
  )
}

/** One line of sample text rendered in the chosen font/size/colours. */
export function TerminalPreview({
  fontFamily,
  fontSize,
  background,
  foreground,
  accent,
  muted
}: {
  fontFamily: string
  fontSize: number
  background: string
  foreground: string
  accent: string
  muted: string
}): JSX.Element {
  return (
    <div className="stg-terminal-preview" style={{ background }}>
      <div style={{ fontFamily, fontSize }}>
        <span style={{ color: muted }}>C:\Users\moder&gt; </span>
        <span style={{ color: foreground }}>git status</span>
      </div>
      <div style={{ fontFamily, fontSize }}>
        <span style={{ color: accent }}>On branch main</span>
        <span style={{ color: foreground }}> — working tree clean</span>
      </div>
    </div>
  )
}
