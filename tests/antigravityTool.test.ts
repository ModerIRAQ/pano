import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../src/main/db'
import {
  AI_CLI_CATALOG,
  catalogAgents,
  ensureAntigravityTool,
  resolveTool,
  SettingsService
} from '../src/main/settings'
import { defaultAppSettings, type AppSettings } from '../src/shared/types'
import { getToolBrand } from '../src/renderer/components/ToolIcon'

describe('Antigravity built-in tool configuration', () => {
  it('places antigravity in AI_CLI_CATALOG', () => {
    expect(AI_CLI_CATALOG).toContain('antigravity')
    expect(AI_CLI_CATALOG[1]).toBe('antigravity')
  })

  it('carries the official name and --dangerously-skip-permissions launch flag in catalogAgents', () => {
    const agent = catalogAgents().find((a) => a.id === 'antigravity')
    expect(agent).toEqual({
      id: 'antigravity',
      name: 'Antigravity',
      command: 'antigravity --dangerously-skip-permissions'
    })
  })

  it('includes Antigravity in defaultAppSettings with --dangerously-skip-permissions', () => {
    const defaults = defaultAppSettings()
    const antigravity = defaults.tools.find((t) => t.name === 'Antigravity')
    expect(antigravity).toBeDefined()
    expect(antigravity?.command).toBe('antigravity --dangerously-skip-permissions')
    expect(antigravity?.launchDirectly).toBe(true)
    expect(defaults.seededTools).toContain('antigravity')
  })

  it('adds Antigravity if missing from existing tools and not tombstoned', () => {
    const settings: AppSettings = {
      ...defaultAppSettings(),
      tools: [
        { name: 'Claude Code', command: 'claude', workingDirectory: '', shell: '', launchDirectly: true },
        { name: 'opencode', command: 'opencode', workingDirectory: '', shell: '', launchDirectly: true }
      ],
      seededTools: ['claude', 'opencode']
    }

    ensureAntigravityTool(settings)

    expect(settings.tools[1].name).toBe('Antigravity')
    expect(settings.tools[1].command).toBe('antigravity --dangerously-skip-permissions')
    expect(settings.tools[1].launchDirectly).toBe(true)
    expect(settings.seededTools).toContain('antigravity')
  })

  it('normalizes bare antigravity or agy command with --dangerously-skip-permissions', () => {
    const settings: AppSettings = {
      ...defaultAppSettings(),
      tools: [
        { name: 'agy', command: 'agy', workingDirectory: 'C:\\work', shell: '', launchDirectly: true }
      ],
      seededTools: []
    }

    ensureAntigravityTool(settings)

    expect(settings.tools[0].name).toBe('Antigravity')
    expect(settings.tools[0].command).toBe('agy --dangerously-skip-permissions')
    expect(settings.tools[0].workingDirectory).toBe('C:\\work')
    expect(settings.seededTools).toContain('antigravity')
  })

  it('preserves existing flags and adds --dangerously-skip-permissions without duplicate', () => {
    const settings: AppSettings = {
      ...defaultAppSettings(),
      tools: [
        {
          name: 'Antigravity',
          command: 'antigravity --model gemini-2.5-pro',
          workingDirectory: '',
          shell: '',
          launchDirectly: true
        }
      ],
      seededTools: ['antigravity']
    }

    ensureAntigravityTool(settings)

    expect(settings.tools[0].command).toBe('antigravity --model gemini-2.5-pro --dangerously-skip-permissions')

    // Calling again does not duplicate the flag
    ensureAntigravityTool(settings)
    expect(settings.tools[0].command).toBe('antigravity --model gemini-2.5-pro --dangerously-skip-permissions')
  })

  it('does not resurrect Antigravity after user deletes it (tombstoned)', () => {
    const settings: AppSettings = {
      ...defaultAppSettings(),
      tools: [
        { name: 'opencode', command: 'opencode', workingDirectory: '', shell: '', launchDirectly: true }
      ],
      seededTools: ['opencode', 'antigravity']
    }

    ensureAntigravityTool(settings)

    expect(settings.tools).toHaveLength(1)
    expect(settings.tools.some((t) => t.name === 'Antigravity')).toBe(false)
  })
})

describe('Antigravity brand and icon identification', () => {
  it('resolves Antigravity with official Google blue accent #3187FF', () => {
    const brand = getToolBrand('Antigravity', 'antigravity --dangerously-skip-permissions')
    expect(brand.id).toBe('antigravity')
    expect(brand.name).toBe('Antigravity')
    expect(brand.accentColor).toBe('#3187FF')
  })

  it('resolves bare agy alias to Antigravity brand', () => {
    const brand = getToolBrand('agy', 'agy')
    expect(brand.id).toBe('antigravity')
    expect(brand.name).toBe('Antigravity')
    expect(brand.accentColor).toBe('#3187FF')
  })

  it('resolves Antigravity CLI to Antigravity brand', () => {
    const brand = getToolBrand('Antigravity CLI', 'antigravity')
    expect(brand.id).toBe('antigravity')
    expect(brand.name).toBe('Antigravity')
  })
})

describe('Antigravity tool resolution', () => {
  it('resolves antigravity query to configured antigravity tool', () => {
    const appSettings = defaultAppSettings()
    const resolved = resolveTool(appSettings, 'antigravity')
    expect(resolved).not.toBeNull()
    expect(resolved?.name).toBe('Antigravity')
    expect(resolved?.command).toBe('antigravity --dangerously-skip-permissions')
  })

  it('resolves agy query to configured antigravity tool as alias', () => {
    const appSettings = defaultAppSettings()
    const resolved = resolveTool(appSettings, 'agy')
    expect(resolved).not.toBeNull()
    expect(resolved?.name).toBe('Antigravity')
  })
})

describe('SettingsService integration with Store for Antigravity', () => {
  it('migrates an existing database to include Antigravity', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pano-settings-antigravity-'))
    const store = new Store(dir)
    try {
      // Seed legacy database with only Claude Code
      const legacy = {
        ...defaultAppSettings(),
        tools: [
          { name: 'Claude Code', command: 'claude', workingDirectory: '', shell: '', launchDirectly: true }
        ],
        seededTools: ['claude']
      }
      store.saveSettingsJson(JSON.stringify(legacy))

      const service = new SettingsService(store)
      expect(service.Settings.tools.some((t) => t.name === 'Antigravity')).toBe(true)
      const ag = service.Settings.tools.find((t) => t.name === 'Antigravity')
      expect(ag?.command).toBe('antigravity --dangerously-skip-permissions')
      service.dispose()
    } finally {
      store.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
