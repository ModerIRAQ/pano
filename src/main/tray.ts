/**
 * System tray.
 *
 * A frameless fullscreen app with no taskbar presence of its own needs a way
 * back to the tray, and the tray icon doubles as the "close to background"
 * affordance. Uses Electron's native `Tray` so it is a real shell icon rather
 * than a notification bubble.
 */
import { app, Menu, nativeImage, Tray } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { Log } from './util/log'

export interface TrayActions {
  show(): void
  hide(): void
  spawnTerminal(): void
  spawnBrowser(): void
  toggleAiBar(): void
  spotlight(): void
  settings(): void
  quit(): void
}

export class TrayIcon {
  private tray: Tray | null = null

  constructor(private actions: TrayActions) {}

  get isVisible(): boolean {
    return this.tray !== null
  }

  /** @returns false when the platform has no tray or the icon is missing. */
  show(iconPath: string): boolean {
    if (this.tray) return true
    const candidates = [iconPath, ...resolveTrayIconCandidates().filter((p) => p !== iconPath)]
    let image = nativeImage.createEmpty()
    let loadedFrom = ''
    for (const candidate of candidates) {
      if (!candidate || !existsSync(candidate)) continue
      const next = nativeImage.createFromPath(candidate)
      if (!next.isEmpty()) {
        image = next
        loadedFrom = candidate
        break
      }
    }
    if (image.isEmpty()) {
      Log.warn(`Tray: icon could not be loaded (checked: ${candidates.join(', ')})`)
      return false
    }
    // A small tray icon is unreadable; let the OS pick the size from the density.
    image.setTemplateImage(false)

    try {
      this.tray = new Tray(image)
    } catch (err) {
      Log.warn(`Tray: could not be created from ${loadedFrom}`, err)
      return false
    }

    this.tray.setToolTip('Pano')
    this.tray.setContextMenu(this.buildMenu())
    this.tray.on('click', () => this.actions.show())
    this.tray.on('double-click', () => this.actions.show())
    // Windows and Linux expect an explicit left-click meaning.
    this.tray.on('right-click', () => this.tray?.popUpContextMenu())
    return true
  }

  private buildMenu(): Menu {
    return Menu.buildFromTemplate([
      { label: 'Show Pano', click: () => this.actions.show() },
      { label: 'Hide to tray', click: () => this.actions.hide() },
      { type: 'separator' },
      { label: 'New Terminal', click: () => this.actions.spawnTerminal() },
      { label: 'New Browser', click: () => this.actions.spawnBrowser() },
      { label: 'Spotlight', click: () => this.actions.spotlight() },
      { label: 'Settings', click: () => this.actions.settings() },
      { label: 'Toggle AI bar', click: () => this.actions.toggleAiBar() },
      { type: 'separator' },
      { label: 'Quit Pano', click: () => this.actions.quit() }
    ])
  }

  hide(): void {
    this.tray?.destroy()
    this.tray = null
  }

  updateToolTip(text: string): void {
    try {
      this.tray?.setToolTip(`Pano — ${text}`)
    } catch {
      /* the tray can go away underneath us on shutdown */
    }
  }
}

export function resolveTrayIconCandidates(
  isPackaged = app.isPackaged,
  resourcesPath = process.resourcesPath,
  mainDir = __dirname
): string[] {
  if (isPackaged) {
    return [
      join(resourcesPath, 'icons', 'tray.png'),
      join(resourcesPath, 'icons', 'icon.ico'),
      join(resourcesPath, 'icons', 'icon.png'),
      join(resourcesPath, 'app.asar.unpacked', 'build', 'tray.png'),
      join(mainDir, '..', '..', 'build', 'tray.png')
    ]
  }
  return [
    join(mainDir, '..', '..', 'build', 'tray.png'),
    join(mainDir, '..', '..', 'build', 'icon.ico'),
    join(mainDir, '..', '..', 'build', 'icon.png')
  ]
}

export function trayIconPath(): string {
  const candidates = resolveTrayIconCandidates()
  return candidates.find((p) => existsSync(p)) ?? candidates[0]
}

export function resolveAppIconCandidates(
  isPackaged = app.isPackaged,
  resourcesPath = process.resourcesPath,
  mainDir = __dirname
): string[] {
  if (isPackaged) {
    return [
      join(resourcesPath, 'icons', 'icon.ico'),
      join(resourcesPath, 'icons', 'icon.png'),
      join(mainDir, '..', '..', 'build', 'icon.ico')
    ]
  }
  return [
    join(mainDir, '..', '..', 'build', 'icon.ico'),
    join(mainDir, '..', '..', 'build', 'icon.png')
  ]
}

export function appIconPath(): string {
  const candidates = resolveAppIconCandidates()
  return candidates.find((p) => existsSync(p)) ?? candidates[0]
}