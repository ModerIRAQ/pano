import { describe, expect, it } from 'vitest'
import {
  agentEntries,
  catalogAgents,
  firstToken,
  isToolDetected,
  resolveTool,
  tombstoneCatalogTool
} from '../src/main/settings'
import { isAgentVisible } from '../src/shared/agents'
import { defaultAppSettings, type AppSettings, type ToolDefinition } from '../src/shared/types'

function tool(overrides: Partial<ToolDefinition> = {}): ToolDefinition {
  return {
    name: 'test',
    command: 'test',
    workingDirectory: '',
    shell: '',
    launchDirectly: true,
    ...overrides
  }
}

function settings(overrides: Partial<AppSettings> = {}): AppSettings {
  return { ...defaultAppSettings(), tools: [], seededTools: [], ...overrides }
}

const installed = (t: ToolDefinition): boolean =>
  t.command.startsWith('opencode') || t.command.startsWith('aider')

describe('agent catalog', () => {
  it('carries the display-name and launch-command overrides', () => {
    const agents = catalogAgents()
    expect(agents).toHaveLength(20)
    expect(agents.find((a) => a.id === 'claude')).toEqual({
      id: 'claude',
      name: 'Claude Code',
      command: 'claude'
    })
    expect(agents.find((a) => a.id === 'antigravity')).toEqual({
      id: 'antigravity',
      name: 'Antigravity',
      command: 'antigravity --dangerously-skip-permissions'
    })
    expect(agents.find((a) => a.id === 'devin')).toEqual({
      id: 'devin',
      name: 'Devin',
      command: 'devin --permission-mode bypass'
    })
    expect(agents.find((a) => a.id === 'qodercli')).toEqual({
      id: 'qodercli',
      name: 'Qoder CLI',
      command: 'qodercli --yolo'
    })
  })

  it('extracts the executable from a command line', () => {
    expect(firstToken('  qodercli --yolo ')).toBe('qodercli')
    expect(firstToken('')).toBe('')
  })

  it('treats non-direct shell tools as present and blank commands as missing', () => {
    const probe = (command: string): string | null =>
      command === 'yes' ? 'C:\\yes.exe' : null
    expect(isToolDetected(tool({ command: 'yes --flag' }), probe)).toBe(true)
    expect(isToolDetected(tool({ command: 'no' }), probe)).toBe(false)
    expect(isToolDetected(tool({ command: 'no', launchDirectly: false }), probe)).toBe(true)
    expect(isToolDetected(tool({ command: '', launchDirectly: false }), probe)).toBe(false)
  })
})

describe('agentEntries', () => {
  it('returns configured tools first, then undetected catalog extras, without duplicates', () => {
    const settingsWithTool = settings({
      tools: [tool({ name: 'opencode', command: 'opencode' })]
    })
    const entries = agentEntries(settingsWithTool, installed)

    expect(entries[0]).toMatchObject({
      key: 'tool:0',
      name: 'opencode',
      installed: true,
      configured: true
    })
    expect(entries.filter((entry) => entry.name === 'opencode')).toHaveLength(1)
    expect(entries.find((entry) => entry.name === 'Qoder CLI')).toMatchObject({
      key: 'catalog:qodercli',
      command: 'qodercli --yolo',
      installed: false,
      configured: false
    })
    // 20 catalog entries in all: one configured opencode plus 19 extras.
    expect(entries).toHaveLength(20)
  })

  it('omits catalog agents tombstoned as deleted, even when detected', () => {
    const entries = agentEntries(settings({ seededTools: ['qodercli'] }), () => true)
    expect(entries.find((entry) => entry.name === 'Qoder CLI')).toBeUndefined()
    expect(entries).toHaveLength(19)
  })

  it('marks configured tools undetected so the default view can hide them', () => {
    const settingsWithTool = settings({
      tools: [tool({ name: 'Claude Code', command: 'claude' })]
    })
    const entries = agentEntries(settingsWithTool, () => false)
    const claude = entries.find((entry) => entry.name === 'Claude Code')
    expect(claude?.installed).toBe(false)
    expect(claude && isAgentVisible(claude, false)).toBe(false)
    expect(claude && isAgentVisible(claude, true)).toBe(true)
  })

  it('keeps shell tools visible because PATH cannot answer for them', () => {
    const settingsWithTool = settings({
      tools: [tool({ name: 'dev server', command: 'npm run dev', launchDirectly: false })]
    })
    const [entry] = agentEntries(settingsWithTool)
    expect(entry.installed).toBe(true)
    expect(isAgentVisible(entry, false)).toBe(true)
  })
})

describe('resolveTool', () => {
  it('prefers a configured tool over a catalog entry with the same executable', () => {
    const custom = tool({ name: 'My Qoder', command: 'qodercli --yolo' })
    const settingsWithTool = settings({ tools: [custom], seededTools: ['qodercli'] })
    expect(resolveTool(settingsWithTool, 'Qoder CLI')).toBe(custom)
    expect(resolveTool(settingsWithTool, 'qodercli')).toBe(custom)
  })

  it('synthesizes a launchable catalog tool when it is neither configured nor tombstoned', () => {
    const resolved = resolveTool(settings(), 'Qoder CLI')
    expect(resolved).toEqual({
      name: 'Qoder CLI',
      command: 'qodercli --yolo',
      workingDirectory: '',
      shell: '',
      launchDirectly: true
    })
  })

  it('refuses to resurrect a tombstoned catalog agent', () => {
    const settingsWithoutQoder = settings({ seededTools: ['qodercli'] })
    expect(resolveTool(settingsWithoutQoder, 'Qoder CLI')).toBeNull()
    expect(resolveTool(settingsWithoutQoder, 'qodercli')).toBeNull()
  })

  it('returns null for an unknown name', () => {
    expect(resolveTool(settings(), 'not-a-real-agent')).toBeNull()
  })
})

describe('tombstoneCatalogTool', () => {
  it('records the catalog id behind a deleted manual tool', () => {
    const settingsWithoutQoder = settings()
    tombstoneCatalogTool(
      settingsWithoutQoder,
      tool({ name: 'My Qoder', command: 'qodercli --yolo' })
    )
    expect(settingsWithoutQoder.seededTools).toContain('qodercli')
    expect(agentEntries(settingsWithoutQoder, () => true).find((e) => e.name === 'Qoder CLI')).toBeUndefined()
  })
})
