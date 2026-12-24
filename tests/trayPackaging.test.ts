import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { isPackaged: false },
  Menu: { buildFromTemplate: vi.fn() },
  nativeImage: { createEmpty: vi.fn(), createFromPath: vi.fn() },
  Tray: vi.fn()
}))

import { resolveAppIconCandidates, resolveTrayIconCandidates } from '../src/main/tray'

describe('tray and window icon packaging', () => {
  it('ships tray.png, icon.ico, and icon.png via extraResources in electron-builder.yml', () => {
    const builderYml = readFileSync(join(process.cwd(), 'electron-builder.yml'), 'utf8')
    expect(builderYml).toContain('extraResources:')
    expect(builderYml).toContain('from: build/tray.png')
    expect(builderYml).toContain('to: icons/tray.png')
    expect(builderYml).toContain('from: build/icon.ico')
    expect(builderYml).toContain('to: icons/icon.ico')
    expect(builderYml).toContain('from: build/icon.png')
    expect(builderYml).toContain('to: icons/icon.png')
  })

  it('resolves packaged tray and app icons under resources/icons first', () => {
    const resDir = join('C:', 'Program Files', 'Pano', 'resources')
    const trayCandidates = resolveTrayIconCandidates(true, resDir, join(resDir, 'app.asar', 'out', 'main'))
    expect(trayCandidates[0]).toBe(join(resDir, 'icons', 'tray.png'))
    expect(trayCandidates).toContain(join(resDir, 'icons', 'icon.ico'))

    const appCandidates = resolveAppIconCandidates(true, resDir, join(resDir, 'app.asar', 'out', 'main'))
    expect(appCandidates[0]).toBe(join(resDir, 'icons', 'icon.ico'))
  })

  it('resolves dev tray and app icons from repository build/', () => {
    const mainDir = join(process.cwd(), 'out', 'main')
    const trayCandidates = resolveTrayIconCandidates(false, '', mainDir)
    expect(trayCandidates[0]).toBe(join(process.cwd(), 'build', 'tray.png'))
    expect(existsSync(trayCandidates[0])).toBe(true)

    const appCandidates = resolveAppIconCandidates(false, '', mainDir)
    expect(appCandidates[0]).toBe(join(process.cwd(), 'build', 'icon.ico'))
    expect(existsSync(appCandidates[0])).toBe(true)
  })
})
