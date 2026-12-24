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
import { useId, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'motion/react'
import { Check, RotateCcw } from 'lucide-react'
import { EASE, useMotionEnabled } from '@renderer/motion/springs'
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
          <SmartDropdown
            value={value}
            options={options}
            ariaLabel={label}
            compact
            onChange={onChange}
          />
        }
      />
    </div>
  )
}

export interface DropdownOption {
  value: string
  label: string
}

/**
 * Viewport- and card-aware glass dropdown rendered in a fixed portal.
 *
 * Measures available space inside `.stg-card` / viewport before painting:
 *  - Opens downward when there is room below.
 *  - Automatically flips upward (`top` placement) when close to the bottom edge,
 *    clamping its list height to the available space so opening a dropdown NEVER
 *    expands `.stg-content` or forces the user to scroll the settings page.
 */
export function SmartDropdown({
  value,
  displayValue,
  placeholder = 'Select…',
  options,
  onChange,
  ariaLabel,
  searchable = false,
  searchPlaceholder = 'Search…',
  filterId,
  allowCustom = false,
  loading = false,
  error = null,
  emptyMessage,
  countLabel,
  compact = false,
  disabled = false
}: {
  value: string
  /** Optional custom label shown on the trigger button instead of matching option label. */
  displayValue?: string
  placeholder?: string
  options: DropdownOption[]
  onChange: (next: string) => void
  ariaLabel?: string
  searchable?: boolean
  searchPlaceholder?: string
  filterId?: string
  /** When searchable, pressing Enter commits the typed query directly. */
  allowCustom?: boolean
  loading?: boolean
  error?: string | null
  emptyMessage?: string
  countLabel?: string
  compact?: boolean
  disabled?: boolean
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const [pos, setPos] = useState<{
    placement: 'top' | 'bottom'
    left: number
    width: number
    top?: number
    bottom?: number
    listMaxHeight: number
  } | null>(null)

  const filtered = useMemo(() => {
    if (!searchable || !query.trim()) return options
    const q = query.toLowerCase()
    return options.filter(
      (o) => o.label.toLowerCase().includes(q) || o.value.toLowerCase().includes(q)
    )
  }, [options, query, searchable])

  const measure = (): void => {
    const trigger = triggerRef.current
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    const card = trigger.closest('.stg-card')
    const cardRect = card?.getBoundingClientRect()
    const boundTop = (cardRect ? Math.max(0, cardRect.top) : 0) + 12
    const boundBottom = (cardRect ? Math.min(window.innerHeight, cardRect.bottom) : window.innerHeight) - 12
    const boundLeft = (cardRect ? Math.max(0, cardRect.left) : 0) + 12
    const boundRight = (cardRect ? Math.min(window.innerWidth, cardRect.right) : window.innerWidth) - 12

    const spaceBelow = Math.max(0, boundBottom - rect.bottom - 8)
    const spaceAbove = Math.max(0, rect.top - boundTop - 8)
    const overhead = searchable ? 86 : 20
    const estimatedList = Math.min(240, Math.max(1, filtered.length) * 32 + 8)
    const desiredHeight = estimatedList + overhead

    const placement: 'top' | 'bottom' =
      spaceBelow < desiredHeight && spaceAbove > spaceBelow ? 'top' : 'bottom'
    const available = placement === 'top' ? spaceAbove : spaceBelow
    const listMaxHeight = Math.max(96, Math.min(240, Math.floor(available - overhead)))
    const minWidth = searchable ? 310 : compact ? 210 : 220
    const maxWidth = Math.max(200, boundRight - boundLeft)
    const width = Math.min(maxWidth, Math.max(rect.width, minWidth))
    const left = Math.max(boundLeft, Math.min(rect.left, boundRight - width))

    if (placement === 'top') {
      setPos({
        placement: 'top',
        left,
        width,
        bottom: Math.round(window.innerHeight - rect.top + 6),
        listMaxHeight
      })
    } else {
      setPos({
        placement: 'bottom',
        left,
        width,
        top: Math.round(rect.bottom + 6),
        listMaxHeight
      })
    }
  }

  useLayoutEffect(() => {
    if (!open) {
      setPos(null)
      return
    }
    setQuery('')
    measure()
    if (searchable) {
      window.requestAnimationFrame(() => inputRef.current?.focus())
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent): void => {
      const target = event.target as Node
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    const onScroll = (event: Event): void => {
      if (menuRef.current && event.target instanceof Node && menuRef.current.contains(event.target)) {
        return
      }
      measure()
    }
    const onResize = (): void => measure()

    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', onResize)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('scroll', onScroll, true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, filtered.length])

  const selectedOption = options.find((o) => o.value === value)
  const triggerText = displayValue ?? selectedOption?.label ?? (value || placeholder)
  const isUp = pos?.placement === 'top'

  return (
    <div className={`stg-model${compact ? ' is-compact' : ''}`}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={`stg-model-trigger${open ? ' is-open' : ''}`}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span>{triggerText}</span>
        <motion.svg
          viewBox="0 0 16 16"
          width="14"
          height="14"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          animate={{ rotate: open ? 180 : 0 }}
          transition={{ duration: 0.16, ease: EASE.out }}
          aria-hidden
        >
          <path d="M4 6.5 8 10.5 12 6.5" />
        </motion.svg>
      </button>

      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {open && pos && (
              <motion.div
                ref={menuRef}
                role="listbox"
                className={`stg-model-menu stg-model-portal glass${isUp ? ' is-up' : ''}`}
                style={{
                  position: 'fixed',
                  left: pos.left,
                  width: pos.width,
                  ...(pos.placement === 'top' ? { bottom: pos.bottom, top: 'auto' } : { top: pos.top, bottom: 'auto' }),
                  transformOrigin: isUp ? 'bottom center' : 'top center'
                }}
                initial={{ opacity: 0, y: isUp ? 6 : -6, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: isUp ? 4 : -4, scale: 0.98 }}
                transition={{ type: 'spring', stiffness: 540, damping: 38 }}
              >
                {searchable && (
                  <>
                    <input
                      ref={inputRef}
                      id={filterId}
                      className="field"
                      autoFocus
                      placeholder={searchPlaceholder}
                      aria-label={searchPlaceholder}
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && allowCustom) {
                          e.preventDefault()
                          onChange(query.trim())
                          setOpen(false)
                        }
                      }}
                    />
                    <div className={`stg-model-count${error && options.length === 0 ? ' is-error' : ''}`}>
                      {loading
                        ? 'Loading…'
                        : error && options.length === 0
                          ? error
                          : options.length === 0
                            ? (emptyMessage ?? 'No options available.')
                            : query
                              ? `Showing ${filtered.length} of ${options.length}`
                              : (countLabel ?? `${options.length} options`)}
                    </div>
                    {error && options.length > 0 && (
                      <div className="stg-model-count is-error">{error}</div>
                    )}
                  </>
                )}

                <div className="stg-model-list" style={{ maxHeight: pos.listMaxHeight }}>
                  {filtered.length === 0 ? (
                    <div className="stg-model-empty">
                      {allowCustom && query.trim()
                        ? `Press Enter to use “${query.trim()}”`
                        : 'No matches.'}
                    </div>
                  ) : (
                    filtered.map((opt) => {
                      const active = opt.value === value
                      return (
                        <button
                          type="button"
                          role="option"
                          aria-selected={active}
                          key={`${opt.value}-${opt.label}`}
                          className={`stg-model-item${active ? ' is-selected' : ''}`}
                          onClick={() => {
                            onChange(opt.value)
                            setOpen(false)
                          }}
                        >
                          <span className="stg-model-item-label">{opt.label}</span>
                          {active && <Check size={12.5} strokeWidth={2.5} className="stg-model-item-check" aria-hidden />}
                        </button>
                      )
                    })
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body
        )}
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
  { value: 'carbon', label: 'Carbon Dark', base: '#000000', wash: 'rgb(50 145 255 / 0.28)', accent: '#ededed' },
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
