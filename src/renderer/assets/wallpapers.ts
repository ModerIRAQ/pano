/**
 * High-quality bundled theme wallpapers.
 *
 * One custom-crafted, 4K high dynamic range wallpaper per theme, tailored
 * specifically for Pano's glassmorphism and color palette:
 * - Obsidian: Midnight emerald/mint aurora borealis over dark mountain silhouettes
 * - Crystal: Nordic glacial icebergs in deep sapphire waters with diamond frost
 * - Prismatic: Floating prism with vivid chromatic dispersion & neon spectral caustics
 * - Light: Minimalist curved alabaster studio interior with soft architectural daylight
 */
import wallpaperCarbon from './wallpaper-carbon.jpg'
import wallpaperObsidian from './wallpaper-obsidian.jpg'
import wallpaperCrystal from './wallpaper-crystal.jpg'
import wallpaperPrismatic from './wallpaper-prismatic.jpg'
import wallpaperLight from './wallpaper-light.jpg'

export type ThemeName = 'carbon' | 'obsidian' | 'crystal' | 'prismatic' | 'light'

export interface WallpaperPreset {
  id: string
  key: string
  name: string
  theme: ThemeName
  asset: string
  subtitle: string
  description: string
}

export const THEME_WALLPAPERS: Record<ThemeName, string> = {
  carbon: wallpaperCarbon,
  obsidian: wallpaperObsidian,
  crystal: wallpaperCrystal,
  prismatic: wallpaperPrismatic,
  light: wallpaperLight
}

export const WALLPAPER_PRESETS: WallpaperPreset[] = [
  {
    id: 'carbon',
    key: 'preset:carbon',
    name: 'Carbon Monolith',
    theme: 'carbon',
    asset: wallpaperCarbon,
    subtitle: 'Architectural pitch-black planes with cool rim light',
    description: 'Studio-lit matte carbon monoliths emerging from pure OLED black with razor-sharp specular edges.'
  },
  {
    id: 'obsidian',
    key: 'preset:obsidian',
    name: 'Obsidian Aurora',
    theme: 'obsidian',
    asset: wallpaperObsidian,
    subtitle: 'Smoked graphite with emerald aurora ribbons',
    description: 'Velvety night sky and dark mountain peaks with vibrant mint & cyan aurora ribbons.'
  },
  {
    id: 'crystal',
    key: 'preset:crystal',
    name: 'Frosted Crystal',
    theme: 'crystal',
    asset: wallpaperCrystal,
    subtitle: 'Nordic glacial ice in sapphire alpine waters',
    description: 'Crisp diamond frost and arctic glacial reflections with deep sapphire shadows.'
  },
  {
    id: 'prismatic',
    key: 'preset:prismatic',
    name: 'Neon Prismatic',
    theme: 'prismatic',
    asset: wallpaperPrismatic,
    subtitle: 'Geometric glass prism with spectral dispersion',
    description: 'Holographic chromatic rainbow dispersion and neon caustics on pure obsidian black.'
  },
  {
    id: 'light',
    key: 'preset:light',
    name: 'Studio Alabaster',
    theme: 'light',
    asset: wallpaperLight,
    subtitle: 'Minimalist curved glass with morning daylight',
    description: 'Warm morning sunlight through sweeping curved architectural glass and alabaster.'
  }
]

/**
 * Resolves a background path or preset token to an image source.
 * Returns null if not a preset (indicating a custom path to be resolved via IPC or file URL).
 */
export function resolveWallpaperPreset(pathOrPreset: string | null | undefined): string | null {
  if (!pathOrPreset) return null
  const trimmed = pathOrPreset.trim()
  if (!trimmed) return null
  if (trimmed === 'preset:carbon' || trimmed.endsWith('wallpaper-carbon.jpg')) return wallpaperCarbon
  if (trimmed === 'preset:obsidian' || trimmed.endsWith('wallpaper-obsidian.jpg')) return wallpaperObsidian
  if (trimmed === 'preset:crystal' || trimmed.endsWith('wallpaper-crystal.jpg')) return wallpaperCrystal
  if (trimmed === 'preset:prismatic' || trimmed.endsWith('wallpaper-prismatic.jpg')) return wallpaperPrismatic
  if (trimmed === 'preset:light' || trimmed.endsWith('wallpaper-light.jpg')) return wallpaperLight
  return null
}

/**
 * Returns the default bundled wallpaper for a given theme.
 */
export function getThemeDefaultWallpaper(theme?: string): string {
  switch (theme) {
    case 'carbon':
      return wallpaperCarbon
    case 'crystal':
      return wallpaperCrystal
    case 'prismatic':
      return wallpaperPrismatic
    case 'light':
      return wallpaperLight
    case 'obsidian':
    default:
      return wallpaperObsidian
  }
}
