import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../src/main/db'
import { AI_CLI_CATALOG, ensureClaudeCodeTool, SettingsService } from '../src/main/settings'
import { defaultAppSettings, type AppSettings, type ToolDefinition } from '../src/shared/types'
import { getToolBrand } from '../src/renderer/components/ToolIcon'

describe('Claude Code built-in tool configuration', () => {
  it('places claude at index 0 of AI_CLI_CATALOG', () => {
    expect(AI_CLI_CATALOG[0]).toBe('claude')
  })

  it('includes Claude Code at index 0 of defaultAppSettings', () => {
    const defaults = defaultAppSettings()
    expect(defaults.tools.length).toBeGreaterThanOrEqual(1)
    expect(defaults.tools[0].name).toBe('Claude Code')
    expect(defaults.tools[0].command).toBe('claude')
    expect(defaults.tools[0].launchDirectly).toBe(true)
    expect(defaults.seededTools).toContain('claude')
  })

  it('prepends Claude Code at index 0 if not present in existing tools', () => {
    const settings: AppSettings = {
      ...defaultAppSettings(),
      tools: [
        { name: 'opencode', command: 'opencode', workingDirectory: '', shell: '', launchDirectly: true },
        { name: 'codex', command: 'codex', workingDirectory: '', shell: '', launchDirectly: true }
      ],
      seededTools: ['opencode', 'codex']
    }

    ensureClaudeCodeTool(settings)

    expect(settings.tools[0].name).toBe('Claude Code')
    expect(settings.tools[0].command).toBe('claude')
    expect(settings.tools[1].name).toBe('opencode')
    expect(settings.tools[2].name).toBe('codex')
    expect(settings.seededTools).toContain('claude')
  })

  it('moves existing claude tool from any position to index 0 and normalizes name', () => {
    const settings: AppSettings = {
      ...defaultAppSettings(),
      tools: [
        { name: 'opencode', command: 'opencode', workingDirectory: '', shell: '', launchDirectly: true },
        { name: 'claude', command: 'claude', workingDirectory: 'C:\\work', shell: '', launchDirectly: true },
        { name: 'gemini', command: 'gemini', workingDirectory: '', shell: '', launchDirectly: true }
      ],
      seededTools: ['opencode', 'gemini']
    }

    ensureClaudeCodeTool(settings)

    expect(settings.tools[0].name).toBe('Claude Code')
    expect(settings.tools[0].command).toBe('claude')
    expect(settings.tools[0].workingDirectory).toBe('C:\\work')
    expect(settings.tools[1].name).toBe('opencode')
    expect(settings.tools[2].name).toBe('gemini')
    expect(settings.seededTools).toContain('claude')
  })

  it('does not confuse openclaude with claude', () => {
    const settings: AppSettings = {
      ...defaultAppSettings(),
      tools: [
        { name: 'openclaude', command: 'openclaude', workingDirectory: '', shell: '', launchDirectly: true }
      ],
      seededTools: ['openclaude']
    }

    ensureClaudeCodeTool(settings)

    expect(settings.tools[0].name).toBe('Claude Code')
    expect(settings.tools[0].command).toBe('claude')
    expect(settings.tools[1].name).toBe('openclaude')
  })

  it('does not resurrect Claude after the user deletes it', () => {
    const settings: AppSettings = {
      ...defaultAppSettings(),
      tools: [
        { name: 'opencode', command: 'opencode', workingDirectory: '', shell: '', launchDirectly: true }
      ],
      seededTools: ['opencode', 'claude']
    }

    ensureClaudeCodeTool(settings)

    expect(settings.tools).toHaveLength(1)
    expect(settings.tools.some((tool) => tool.command === 'claude')).toBe(false)
  })
})

describe('Claude Code brand and icon identification', () => {
  it('resolves Claude Code with official Anthropic terracotta accent', () => {
    const brand = getToolBrand('Claude Code', 'claude')
    expect(brand.id).toBe('claude')
    expect(brand.name).toBe('Claude Code')
    expect(brand.accentColor).toBe('#d97757')
  })

  it('resolves bare claude command to Claude Code brand', () => {
    const brand = getToolBrand('claude', 'claude')
    expect(brand.id).toBe('claude')
    expect(brand.name).toBe('Claude Code')
  })

  it('resolves openclaude brand distinctly', () => {
    const brand = getToolBrand('openclaude', 'openclaude')
    expect(brand.id).toBe('claude')
    expect(brand.name).toBe('OpenClaude')
    expect(brand.accentColor).toBe('#d97757')
  })
})

describe('SettingsService integration with Store', () => {
  it('migrates an existing database to place Claude Code at index 0', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pano-settings-claude-'))
    const store = new Store(dir)
    try {
      // Seed legacy database without Claude Code
      const legacy = {
        ...defaultAppSettings(),
        tools: [
          { name: 'opencode', command: 'opencode', workingDirectory: '', shell: '', launchDirectly: true },
          { name: 'codex', command: 'codex', workingDirectory: '', shell: '', launchDirectly: true }
        ],
        seededTools: ['opencode', 'codex', 'antigravity', 'devin']
      }
      store.saveSettingsJson(JSON.stringify(legacy))

      const service = new SettingsService(store)
      expect(service.Settings.tools[0].name).toBe('Claude Code')
      expect(service.Settings.tools[0].command).toBe('claude')
      expect(service.Settings.tools[1].name).toBe('opencode')
      expect(service.Settings.tools[2].name).toBe('codex')
      service.dispose()
    } finally {
      store.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
