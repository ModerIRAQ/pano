/**
 * Appearance — how the workspace looks: the OS material, the glass, the pane
 * geometry, accessibility, and the wallpaper.
 */
import { useSettingsStore } from '@renderer/state/settingsStore'
import { Check } from 'lucide-react'
import { WALLPAPER_PRESETS, resolveWallpaperPreset, getThemeDefaultWallpaper } from '@renderer/assets/wallpapers'
import { GhostPane, SettingRow, Slider, Switch, AppThemePicker } from '../controls'
import type { SettingsEntry } from '../registry'

export function useAppearanceEntries(): SettingsEntry[] {
  const settings = useSettingsStore((s) => s.settings)
  const patch = useSettingsStore((s) => s.patch)
  const pickImage = useSettingsStore((s) => s.pickImage)
  const clearBackground = useSettingsStore((s) => s.clearBackground)
  const setBackgroundPath = useSettingsStore((s) => s.setBackgroundPath)
  const backgroundDataUrl = useSettingsStore((s) => s.backgroundDataUrl)

  return [
    {
      id: 'appearance.theme',
      group: 'appearance',
      title: 'Theme',
      description: 'Interface theme: Carbon Dark, Smoked Obsidian, Frosted Crystal, Prismatic, or Daylight.',
      keywords: ['theme', 'appearance', 'carbon', 'dark', 'oled', 'obsidian', 'crystal', 'prismatic', 'light', 'glassmorphism', 'style', 'color'],
      render: () => (
        <SettingRow
          title="Theme"
          description="Choose your workspace surface palette and contrast style."
          resetKey="theme"
          control={<AppThemePicker value={settings.theme ?? 'obsidian'} onChange={(next) => void patch({ theme: next })} />}
        />
      )
    },
    {
      id: 'appearance.blurEffect',
      group: 'appearance',
      title: 'Backdrop blur',
      description: 'Real-time optical blur behind glass surfaces. Disable for clean translucent tint and minimum GPU usage.',
      keywords: ['blur', 'backdrop', 'frost', 'filter', 'performance', 'glass'],
      render: () => (
        <SettingRow
          title="Backdrop blur"
          description="Real-time optical blur behind glass surfaces."
          resetKey="blurEffect"
          control={
            <Switch
              label="Backdrop blur"
              checked={settings.blurEffect ?? true}
              onChange={(next) => void patch({ blurEffect: next })}
            />
          }
        />
      )
    },

    {
      id: 'appearance.glass',
      group: 'appearance',
      title: 'Glass panes',
      description:
        'Translucent tint over the wallpaper instead of a flat fill. Off paints the same colour opaque.',
      keywords: ['glass', 'translucent', 'opaque', 'tint', 'wallpaper', 'flat'],
      render: () => (
        <SettingRow
          title="Glass panes"
          description="Translucent tint over the wallpaper instead of a flat fill. Off paints the same colour opaque."
          resetKey="glassPanes"
          control={
            <Switch
              label="Glass panes"
              checked={settings.glassPanes}
              onChange={(next) => void patch({ glassPanes: next })}
            />
          }
        />
      )
    },
    {
      id: 'appearance.shadows',
      group: 'appearance',
      title: 'UI shadows',
      description: 'Soft drop shadows around panes, rails, and floating surfaces. Off renders crisp flat borders.',
      keywords: ['shadow', 'shadows', 'drop shadow', 'elevation', 'flat', 'border', 'minimal'],
      render: () => (
        <SettingRow
          title="UI shadows"
          description="Soft drop shadows around panes, rails, and floating surfaces. Off renders crisp flat borders."
          resetKey="shadows"
          control={
            <Switch
              label="UI shadows"
              checked={settings.shadows ?? true}
              onChange={(next) => void patch({ shadows: next })}
            />
          }
        />
      )
    },
    {
      id: 'appearance.toolOpacity',
      group: 'appearance',
      title: 'Pane opacity',
      description: 'How solid the pane surfaces are over the wallpaper.',
      keywords: ['transparent', 'opacity', 'solid'],
      render: () => (
        <Slider
          label="Pane opacity"
          help="How solid the pane surfaces are over the wallpaper."
          resetKey="toolOpacity"
          value={settings.toolOpacity}
          min={0.4}
          max={1}
          step={0.05}
          format={(value) => `${Math.round(value * 100)}%`}
          onChange={(value) => void patch({ toolOpacity: value })}
        />
      )
    },
    {
      id: 'appearance.radius',
      group: 'appearance',
      title: 'Corner radius',
      description: 'The pane corners — watch the ghost pane change with the slider.',
      keywords: ['round', 'corner', 'radius'],
      render: () => (
        <>
          <Slider
            label="Corner radius"
            resetKey="toolCornerRadius"
            value={settings.toolCornerRadius}
            min={0}
            max={40}
            step={1}
            format={(value) => `${Math.round(value)}px`}
            onChange={(value) => void patch({ toolCornerRadius: value })}
          />
          <GhostPane radius={settings.toolCornerRadius} opacity={settings.toolOpacity} />
        </>
      )
    },
    {
      id: 'appearance.scale',
      group: 'appearance',
      title: 'Interface scale',
      description: 'Scales type and controls without changing the pane geometry.',
      keywords: ['zoom', 'size', 'dpi'],
      render: () => (
        <Slider
          label="Interface scale"
          help="Scales type and controls without changing the pane geometry."
          resetKey="uiScale"
          value={settings.uiScale}
          min={0.8}
          max={1.4}
          step={0.05}
          format={(value) => `${Math.round(value * 100)}%`}
          onChange={(value) => void patch({ uiScale: value })}
        />
      )
    },
    {
      id: 'appearance.bgOpacity',
      group: 'appearance',
      title: 'Background opacity',
      description: 'Dim the wallpaper behind the panes.',
      keywords: ['wallpaper', 'dim', 'background'],
      render: () => (
        <Slider
          label="Background opacity"
          help="Dim the wallpaper behind the panes."
          resetKey="backgroundOpacity"
          value={settings.backgroundOpacity}
          min={0.2}
          max={1}
          step={0.05}
          format={(value) => `${Math.round(value * 100)}%`}
          onChange={(value) => void patch({ backgroundOpacity: value })}
        />
      )
    },
    {
      id: 'appearance.gridPadding',
      group: 'appearance',
      title: 'Frame margin',
      description: 'One margin, applied evenly to all four sides — under the title bar, both window edges and the sunken capsule edge.',
      keywords: ['margin', 'frame', 'edge', 'spacing', 'four sides', 'even', 'padding'],
      render: () => (
        <Slider
          label="Frame margin"
          help="One margin, applied evenly to all four sides — under the title bar, both window edges and the sunken capsule edge."
          resetKey="gridPadding"
          value={settings.gridPadding}
          min={0}
          max={80}
          step={2}
          format={(value) => `${Math.round(value)}px`}
          onChange={(value) => void patch({ gridPadding: value })}
        />
      )
    },
    {
      id: 'appearance.gridGap',
      group: 'appearance',
      title: 'Pane spacing',
      description: 'Space between neighbouring panes. Separate from the frame margin, so the outer rhythm never shifts when panes move.',
      keywords: ['spacing', 'gutter', 'gap', 'between panes', 'even'],
      render: () => (
        <Slider
          label="Pane spacing"
          help="Space between neighbouring panes. Separate from the frame margin, so the outer rhythm never shifts when panes move."
          resetKey="gridGap"
          value={settings.gridGap}
          min={0}
          max={48}
          step={2}
          format={(value) => `${Math.round(value)}px`}
          onChange={(value) => void patch({ gridGap: value })}
        />
      )
    },
    {
      id: 'appearance.highContrast',
      group: 'appearance',
      sub: 'Accessibility',
      title: 'High contrast',
      description: 'Black, white and yellow — every surface repainted for legibility.',
      keywords: ['contrast', 'accessibility', 'a11y'],
      render: () => (
        <SettingRow
          title="High contrast"
          description="Black, white and yellow — every surface repainted for legibility."
          resetKey="highContrast"
          control={
            <Switch
              label="High contrast"
              checked={settings.highContrast}
              onChange={(next) => void patch({ highContrast: next })}
            />
          }
        />
      )
    },
    {
      id: 'appearance.reduceMotion',
      group: 'appearance',
      sub: 'Accessibility',
      title: 'Reduce motion',
      description: 'Collapse springs and slides to instant state changes.',
      keywords: ['motion', 'animation', 'accessibility', 'a11y'],
      render: () => (
        <SettingRow
          title="Reduce motion"
          description="Collapse springs and slides to instant state changes."
          resetKey="reduceMotion"
          control={
            <Switch
              label="Reduce motion"
              checked={settings.reduceMotion}
              onChange={(next) => void patch({ reduceMotion: next })}
            />
          }
        />
      )
    },
    {
      id: 'appearance.background',
      group: 'appearance',
      title: 'Background image',
      description: 'Curated wallpapers for each theme, or choose your own custom picture.',
      keywords: ['wallpaper', 'image', 'picture', 'photo', 'preset', 'carbon', 'obsidian', 'crystal', 'prismatic', 'light'],
      inline: false,
      render: () => {
        const isAmbient = settings.backgroundImagePath === 'none' || settings.backgroundImagePath === 'ambient'
        const activePreset = resolveWallpaperPreset(settings.backgroundImagePath)
        const currentTheme = settings.theme || 'obsidian'
        const previewSrc = isAmbient
          ? null
          : (activePreset ?? backgroundDataUrl ?? getThemeDefaultWallpaper(currentTheme))

        return (
          <div className="stg-wallpaper-section">
            <div className="stg-wallpaper-gallery" role="radiogroup" aria-label="Wallpaper presets">
              {WALLPAPER_PRESETS.map((preset) => {
                const isSelected =
                  settings.backgroundImagePath === preset.key ||
                  (!settings.backgroundImagePath && preset.theme === currentTheme)
                return (
                  <button
                    key={preset.id}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    className={`stg-wallpaper-card${isSelected ? ' is-active' : ''}`}
                    onClick={() => void setBackgroundPath(preset.key)}
                    title={`${preset.name} — ${preset.subtitle}`}
                  >
                    <div
                      className="stg-wallpaper-thumb"
                      style={{ backgroundImage: `url(${preset.asset})` }}
                    >
                      {isSelected && (
                        <span className="stg-wallpaper-badge" aria-hidden>
                          <Check size={11} strokeWidth={2.8} />
                        </span>
                      )}
                    </div>
                    <div className="stg-wallpaper-info">
                      <span className="stg-wallpaper-title">{preset.name}</span>
                      <span className="stg-wallpaper-tag">{preset.theme}</span>
                    </div>
                  </button>
                )
              })}
              <button
                type="button"
                role="radio"
                aria-checked={isAmbient}
                className={`stg-wallpaper-card${isAmbient ? ' is-active' : ''}`}
                onClick={() => void clearBackground()}
                title="Theme ambient field without background photograph"
              >
                <div className="stg-wallpaper-thumb is-ambient">
                  {isAmbient && (
                    <span className="stg-wallpaper-badge" aria-hidden>
                      <Check size={11} strokeWidth={2.8} />
                    </span>
                  )}
                </div>
                <div className="stg-wallpaper-info">
                  <span className="stg-wallpaper-title">Ambient Field</span>
                  <span className="stg-wallpaper-tag">Minimal</span>
                </div>
              </button>
            </div>

            <div className="stg-media">
              <div
                className="stg-media-preview"
                style={previewSrc ? { backgroundImage: `url(${previewSrc})` } : undefined}
              >
                {!previewSrc && <span>Theme ambient field</span>}
              </div>
              <div className="stg-media-body">
                <div className="stg-media-actions">
                  <button className="btn btn-ghost" onClick={() => void pickImage()}>
                    Browse custom…
                  </button>
                  {settings.backgroundImagePath && (
                    <button className="btn btn-ghost" onClick={() => void clearBackground()}>
                      Reset to ambient
                    </button>
                  )}
                </div>
                <input
                  className="field stg-media-path"
                  placeholder="preset:carbon, preset:obsidian, or path to image"
                  aria-label="Background image path"
                  value={settings.backgroundImagePath}
                  onChange={(event) => {
                    void patch({ backgroundImagePath: event.target.value })
                  }}
                  onBlur={(event) => {
                    const next = event.target.value.trim()
                    void setBackgroundPath(next)
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') event.currentTarget.blur()
                  }}
                />
              </div>
            </div>
          </div>
        )
      }
    }
  ]
}
