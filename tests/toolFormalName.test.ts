import { describe, expect, it } from 'vitest'
import {
  displayName,
  stripProcessVersion
} from '../src/main/processTree'
import {
  getToolFormalName,
  stripToolVersion,
  getToolBrand
} from '../src/renderer/components/ToolIcon'

describe('stripToolVersion and stripProcessVersion', () => {
  it('strips semver suffixes, build numbers, and extensions', () => {
    expect(stripToolVersion('qodercli-1.1.83.exe')).toBe('qodercli')
    expect(stripToolVersion('qodercli-1.1.83')).toBe('qodercli')
    expect(stripToolVersion('devin-3000.11.234')).toBe('devin')
    expect(stripToolVersion('tool-v2.1.0')).toBe('tool')
    expect(stripToolVersion('tool_1.0.0')).toBe('tool')
    expect(stripToolVersion('tool@2.0.0')).toBe('tool')
    expect(stripToolVersion('plain')).toBe('plain')
    expect(stripToolVersion('')).toBe('')

    expect(stripProcessVersion('qodercli-1.1.83.exe')).toBe('qodercli')
    expect(stripProcessVersion('devin.exe')).toBe('devin')
    expect(stripProcessVersion('custom-tool-1.0.0')).toBe('custom-tool')
  })
})

describe('getToolFormalName for pane title bar', () => {
  it('formats qodercli-1.1.83 to Qoder CLI (formal name without version)', () => {
    expect(getToolFormalName('qodercli-1.1.83')).toBe('Qoder CLI')
    expect(getToolFormalName('qodercli-1.1.83.exe')).toBe('Qoder CLI')
    expect(getToolFormalName('qodercli')).toBe('Qoder CLI')
  })

  it('formats antigravity and agy to Antigravity', () => {
    expect(getToolFormalName('antigravity')).toBe('Antigravity')
    expect(getToolFormalName('agy')).toBe('Antigravity')
  })

  it('formats devin to Devin', () => {
    expect(getToolFormalName('devin')).toBe('Devin')
    expect(getToolFormalName('DEVIN.EXE')).toBe('Devin')
  })

  it('formats claude to Claude Code', () => {
    expect(getToolFormalName('claude')).toBe('Claude Code')
    expect(getToolFormalName('claude-code')).toBe('Claude Code')
  })

  it('formats other flagship tools to their formal names', () => {
    expect(getToolFormalName('opencode')).toBe('OpenCode')
    expect(getToolFormalName('codex')).toBe('Codex')
    expect(getToolFormalName('gemini')).toBe('Gemini')
    expect(getToolFormalName('cmdc')).toBe('Command Code')
    expect(getToolFormalName('aider')).toBe('Aider')
  })

  it('strips version for unknown tools without displaying version numbers', () => {
    expect(getToolFormalName('mytool-1.2.3')).toBe('mytool')
    expect(getToolFormalName('custom-agent-v0.9.1')).toBe('custom-agent')
  })

  it('returns empty string for idle terminal with no process and generic Terminal fallback', () => {
    expect(getToolFormalName('', '', 'Terminal')).toBe('')
  })

  it('resolves formal name from startup command or formal title during pane boot before process reports', () => {
    expect(getToolFormalName('', 'devin --permission-mode bypass', 'Devin')).toBe('Devin')
    expect(getToolFormalName('', 'qodercli --yolo', 'Qoder CLI')).toBe('Qoder CLI')
    expect(getToolFormalName('', 'antigravity --dangerously-skip-permissions', 'Antigravity')).toBe('Antigravity')
  })
})

describe('displayName in processTree', () => {
  it('formats versioned qodercli executable as Qoder CLI', () => {
    expect(displayName('qodercli-1.1.83.exe', '')).toBe('Qoder CLI')
    expect(displayName('qodercli-1.1.81.exe', '')).toBe('Qoder CLI')
  })

  it('formats antigravity and devin as formal names', () => {
    expect(displayName('antigravity', '')).toBe('Antigravity')
    expect(displayName('agy.exe', '')).toBe('Antigravity')
    expect(displayName('devin.exe', '')).toBe('Devin')
  })

  it('strips version from arbitrary executable images', () => {
    expect(displayName('mytool-2.0.1.exe', '')).toBe('mytool')
  })
})
