import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../src/main/db'
import {
  AI_CLI_CATALOG,
  catalogAgents,
  ensureDevinTool,
  resolveTool,
  SettingsService
} from '../src/main/settings'
import { defaultAppSettings, type AppSettings } from '../src/shared/types'
import { getToolBrand } from '../src/renderer/components/ToolIcon'
import { displayName } from '../src/main/processTree'

describe('Devin built-in tool configuration', () => {
  it('places devin in AI_CLI_CATALOG', () => {
    expect(AI_CLI_CATALOG).toContain('devin')
    expect(AI_CLI_CATALOG[2]).toBe('devin')
  })

  it('carries the official name and --permission-mode bypass launch flag in catalogAgents', () => {
    const agent = catalogAgents().find((a) => a.id === 'devin')
    expect(agent).toEqual({
      id: 'devin',
      name: 'Devin',
      command: 'devin --permission-mode bypass'
    })
  })

  it('includes Devin in defaultAppSettings with --permission-mode bypass', () => {
    const defaults = defaultAppSettings()
    const devin = defaults.tools.find((t) => t.name === 'Devin')
    expect(devin).toBeDefined()
    expect(devin?.command).toBe('devin --permission-mode bypass')
    expect(devin?.launchDirectly).toBe(true)
    expect(defaults.seededTools).toContain('devin')
  })

  it('adds Devin if missing from existing tools and not tombstoned', () => {
    const settings: AppSettings = {
      ...defaultAppSettings(),
      tools: [
        { name: 'Claude Code', command: 'claude', workingDirectory: '', shell: '', launchDirectly: true },
        { name: 'Antigravity', command: 'antigravity --dangerously-skip-permissions', workingDirectory: '', shell: '', launchDirectly: true },
        { name: 'opencode', command: 'opencode', workingDirectory: '', shell: '', launchDirectly: true }
      ],
      seededTools: ['claude', 'antigravity', 'opencode']
    }

    ensureDevinTool(settings)

    expect(settings.tools[2].name).toBe('Devin')
    expect(settings.tools[2].command).toBe('devin --permission-mode bypass')
    expect(settings.tools[2].launchDirectly).toBe(true)
    expect(settings.seededTools).toContain('devin')
  })

  it('normalizes bare devin command with --permission-mode bypass', () => {
    const settings: AppSettings = {
      ...defaultAppSettings(),
      tools: [
        { name: 'devin', command: 'devin', workingDirectory: 'C:\\work', shell: '', launchDirectly: true }
      ],
      seededTools: []
    }

    ensureDevinTool(settings)

    expect(settings.tools[0].name).toBe('Devin')
    expect(settings.tools[0].command).toBe('devin --permission-mode bypass')
    expect(settings.tools[0].workingDirectory).toBe('C:\\work')
    expect(settings.seededTools).toContain('devin')
  })

  it('preserves existing flags and adds --permission-mode bypass without duplicate', () => {
    const settings: AppSettings = {
      ...defaultAppSettings(),
      tools: [
        {
          name: 'Devin',
          command: 'devin --prompt "Fix bug"',
          workingDirectory: '',
          shell: '',
          launchDirectly: true
        }
      ],
      seededTools: ['devin']
    }

    ensureDevinTool(settings)

    expect(settings.tools[0].command).toBe('devin --prompt "Fix bug" --permission-mode bypass')

    // Calling again does not duplicate the flag
    ensureDevinTool(settings)
    expect(settings.tools[0].command).toBe('devin --prompt "Fix bug" --permission-mode bypass')
  })

  it('does not resurrect Devin after user deletes it (tombstoned)', () => {
    const settings: AppSettings = {
      ...defaultAppSettings(),
      tools: [
        { name: 'opencode', command: 'opencode', workingDirectory: '', shell: '', launchDirectly: true }
      ],
      seededTools: ['opencode', 'devin']
    }

    ensureDevinTool(settings)

    expect(settings.tools).toHaveLength(1)
    expect(settings.tools.some((t) => t.name === 'Devin')).toBe(false)
  })
})

describe('Devin brand and icon identification', () => {
  it('resolves Devin with official green accent #21C19A', () => {
    const brand = getToolBrand('Devin', 'devin --permission-mode bypass')
    expect(brand.id).toBe('devin')
    expect(brand.name).toBe('Devin')
    expect(brand.accentColor).toBe('#21C19A')
  })

  it('resolves Devin CLI to Devin brand', () => {
    const brand = getToolBrand('Devin CLI', 'devin')
    expect(brand.id).toBe('devin')
    expect(brand.name).toBe('Devin')
    expect(brand.accentColor).toBe('#21C19A')
  })
})

describe('Devin tool resolution', () => {
  it('resolves devin query to configured devin tool', () => {
    const appSettings = defaultAppSettings()
    const resolved = resolveTool(appSettings, 'devin')
    expect(resolved).not.toBeNull()
    expect(resolved?.name).toBe('Devin')
    expect(resolved?.command).toBe('devin --permission-mode bypass')
  })
})

describe('Devin process display name', () => {
  it('formats devin process image as Devin', () => {
    expect(displayName('devin', '')).toBe('Devin')
    expect(displayName('DEVIN.EXE', '')).toBe('Devin')
  })
})

describe('SettingsService integration with Store for Devin', () => {
  it('migrates an existing database to include Devin', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pano-settings-devin-'))
    const store = new Store(dir)
    try {
      // Seed legacy database with Claude Code and Antigravity
      const legacy = {
        ...defaultAppSettings(),
        tools: [
          { name: 'Claude Code', command: 'claude', workingDirectory: '', shell: '', launchDirectly: true },
          { name: 'Antigravity', command: 'antigravity --dangerously-skip-permissions', workingDirectory: '', shell: '', launchDirectly: true }
        ],
        seededTools: ['claude', 'antigravity']
      }
      store.saveSettingsJson(JSON.stringify(legacy))

      const service = new SettingsService(store)
      expect(service.Settings.tools.some((t) => t.name === 'Devin')).toBe(true)
      const devin = service.Settings.tools.find((t) => t.name === 'Devin')
      expect(devin?.command).toBe('devin --permission-mode bypass')
      service.dispose()
    } finally {
      store.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
