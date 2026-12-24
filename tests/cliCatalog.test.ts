import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CLI_TOOL_SPECS,
  executableAliasesFor,
  findCliToolSpec,
  installCommandForTool,
  resolveCliWindowsDirs
} from '../src/shared/cliCatalog'
import {
  clearWhichCache,
  resolveLaunchExecutable,
  resolveTool,
  searchDirectories,
  tombstoneCatalogTool,
  which
} from '../src/main/settings'
import { defaultAppSettings, type AppSettings } from '../src/shared/types'

describe('unified CLI tool catalog', () => {
  it('defines Windows fallback directories for standalone CLI installers including Qoder CLI and Devin', () => {
    const dirs = resolveCliWindowsDirs({
      home: 'C:\\Users\\alice',
      localAppData: 'C:\\Users\\alice\\AppData\\Local',
      appData: 'C:\\Users\\alice\\AppData\\Roaming'
    })
    expect(dirs).toContain('C:\\Users\\alice\\.qoder\\bin\\qodercli')
    expect(dirs).toContain('C:\\Users\\alice\\.qoder\\entry')
    expect(dirs).toContain('C:\\Users\\alice\\AppData\\Local\\devin\\cli\\bin')
    expect(dirs).toContain('C:\\Users\\alice\\AppData\\Local\\agy\\bin')
    expect(dirs).toContain('C:\\Users\\alice\\.claude\\local')
  })

  it('resolves bidirectional executable aliases from the catalog', () => {
    expect(executableAliasesFor('qodercli')).toEqual(['qoder'])
    expect(executableAliasesFor('qoder')).toEqual(['qodercli'])
    expect(executableAliasesFor('qodercli.exe')).toEqual(['qoder'])
    expect(executableAliasesFor('antigravity')).toEqual(['agy'])
    expect(executableAliasesFor('agy')).toEqual(['antigravity'])
    expect(executableAliasesFor('codex')).toEqual([])
  })

  it('resolves suggested install commands consistently by name, command, or alias', () => {
    expect(installCommandForTool('Qoder CLI')).toContain('qoder.com/install.ps1')
    expect(installCommandForTool('custom', 'qodercli --yolo')).toContain('qoder.com/install.ps1')
    expect(installCommandForTool('qoder')).toContain('qoder.com/install.ps1')
    expect(installCommandForTool('Antigravity')).toContain('antigravity.google/install.ps1')
    expect(installCommandForTool('agy')).toContain('antigravity.google/install.ps1')
    expect(installCommandForTool('Claude Code')).toContain('@anthropic-ai/claude-code')
    expect(installCommandForTool('Devin')).toContain('npm install -g devin')
    expect(installCommandForTool('nonexistent-tool')).toBeNull()
  })

  it('finds built-in specs by id, display name, or alias', () => {
    expect(findCliToolSpec('qoder')?.id).toBe('qodercli')
    expect(findCliToolSpec('Qoder CLI')?.id).toBe('qodercli')
    expect(findCliToolSpec('agy --dangerously-skip-permissions')?.id).toBe('antigravity')
    expect(CLI_TOOL_SPECS).toHaveLength(20)
  })
})

describe('which / resolveLaunchExecutable / resolveTool hardening', () => {
  const savedEnv = {
    PATH: process.env.PATH,
    Path: process.env.Path,
    PATHEXT: process.env.PATHEXT
  }
  const tempDirs: string[] = []

  function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'pano-cli-test-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    process.env.PATH = savedEnv.PATH
    process.env.Path = savedEnv.Path
    process.env.PATHEXT = savedEnv.PATHEXT
    clearWhichCache()
    searchDirectories(true)
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('handles quoted PATH entries, empty PATHEXT, and ignores directories named like executables', () => {
    const dir = makeTempDir()
    // Directory masquerading as a binary should not satisfy which().
    mkdirSync(join(dir, 'fakecli.exe'))
    writeFileSync(join(dir, 'realcli.cmd'), '@echo off\r\n')

    process.env.PATH = `"${dir}"`
    process.env.Path = `"${dir}"`
    process.env.PATHEXT = ''
    searchDirectories(true)

    expect(which('fakecli')).toBeNull()
    expect(which('realcli')).toBe(join(dir, 'realcli.cmd'))
  })

  it('resolves qodercli via qoder alias when only qoder.cmd is present on PATH', () => {
    const dir = makeTempDir()
    writeFileSync(join(dir, 'qoder.cmd'), '@echo off\r\n')

    process.env.PATH = dir
    process.env.Path = dir
    searchDirectories(true)

    // If the host machine does not already have qodercli installed elsewhere in HKLM/HKCU,
    // which('qodercli') still resolves through the qoder.cmd alias.
    const resolved = which('qodercli', true)
    expect(resolved).not.toBeNull()
    expect(resolveLaunchExecutable('qodercli')).toMatch(/^qoder(cli)?$/i)
  })

  it('resolves and tombstones catalog tools across sibling aliases (qoder <-> qodercli)', () => {
    const settings: AppSettings = {
      ...defaultAppSettings(),
      tools: [
        {
          name: 'My Qoder',
          command: 'qoder --yolo',
          workingDirectory: '',
          shell: '',
          launchDirectly: true
        }
      ],
      seededTools: []
    }

    expect(resolveTool(settings, 'qodercli')?.name).toBe('My Qoder')
    expect(resolveTool(settings, 'Qoder CLI')?.name).toBe('My Qoder')

    tombstoneCatalogTool(settings, settings.tools[0])
    expect(settings.seededTools).toContain('qodercli')
  })

  it('keeps the Goose SVG path in ToolIcon syntactically valid', () => {
    const src = readFileSync(join(process.cwd(), 'src', 'renderer', 'components', 'ToolIcon.tsx'), 'utf8')
    expect(src).not.toContain('38.2939 6.29442 38.289 6.29148 38.2851 6.28757C')
    expect(src).toContain('38.2939 6.29442S38.289 6.29148 38.2851 6.28757C')
  })
})
