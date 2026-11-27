/**
 * AV/EDR behavioral hygiene, terminal environment identification, and native
 * Win32 N-API (`win_sys`) regression tests.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildEnvironment } from '../src/main/pty'
import { getWinSys } from '../src/main/winSys'

const read = (relative: string): string => readFileSync(join(__dirname, '..', relative), 'utf8')

/** Strip comments so prose explaining old traps never triggers a false match. */
const stripComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

describe('AV/EDR LOLBin hygiene guards', () => {
  it('processTree.ts does not spawn powershell.exe, WMI/CIM, or execFile', () => {
    const code = stripComments(read('src/main/processTree.ts'))
    expect(code).not.toContain('powershell.exe')
    expect(code).not.toContain('Get-CimInstance')
    expect(code).not.toContain('execFile')
  })

  it('settings.ts does not spawn reg.exe or execFileSync', () => {
    const code = stripComments(read('src/main/settings.ts'))
    expect(code).not.toContain('reg.exe')
    expect(code).not.toContain('execFileSync')
  })

  it('pty.ts does not spawn taskkill.exe, touch ConsoleHost_history.txt, or inject inline initScript', () => {
    const code = stripComments(read('src/main/pty.ts'))
    expect(code).not.toContain('taskkill.exe')
    expect(code).not.toContain('ConsoleHost_history.txt')
    expect(code).not.toContain('initScript')
    expect(code).not.toContain('Import-Module')
  })

  it('main runtime modules never pass ExecutionPolicy Bypass', () => {
    for (const file of ['src/main/pty.ts', 'src/main/processTree.ts', 'src/main/speech.ts']) {
      const code = stripComments(read(file))
      expect(code, file).not.toContain('ExecutionPolicy')
      expect(code, file).not.toContain('Bypass')
    }
  })
})

describe('modern terminal environment identification', () => {
  it('sets TERM, COLORTERM, TERM_PROGRAM, and WT_SESSION without the ColorTERM typo', () => {
    const env = buildEnvironment('pane-test-uid')
    expect(env.TERM).toBe('xterm-256color')
    expect(env.COLORTERM).toBe('truecolor')
    expect(env.TERM_PROGRAM).toBe('Pano')
    expect(env).not.toHaveProperty('ColorTERM')
    if (process.platform === 'win32') {
      expect(env.WT_SESSION).toBeTruthy()
      if (!process.env.WT_SESSION) {
        expect(env.WT_SESSION).toBe('pane-test-uid')
      }
    }
  })
})

describe.runIf(process.platform === 'win32')('native win_sys N-API addon', () => {
  it('loads the compiled native addon cleanly', () => {
    const winSys = getWinSys()
    expect(winSys).not.toBeNull()
  })

  it('enumerates processes including the current process without PowerShell', () => {
    const winSys = getWinSys()!
    const procs = winSys.listProcesses()
    expect(procs.length).toBeGreaterThan(0)
    const self = procs.find((p) => p.pid === process.pid)
    expect(self).toBeDefined()
    expect(self!.name.length).toBeGreaterThan(0)
  })

  it('reads the current process command line via NtQueryInformationProcess', () => {
    const winSys = getWinSys()!
    const cmd = winSys.getProcessCommandLine(process.pid)
    expect(typeof cmd).toBe('string')
    expect(cmd.length).toBeGreaterThan(0)
  })

  it('reads HKLM Environment Path via RegGetValueW and returns empty for missing keys', () => {
    const winSys = getWinSys()!
    const hklmPath = winSys.readRegistryString(
      'HKLM',
      'SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment',
      'Path'
    )
    expect(hklmPath.length).toBeGreaterThan(0)
    expect(winSys.readRegistryString('HKLM', 'SOFTWARE\\PanoDoesNotExist_Test', 'Nope')).toBe('')
  })

  it('killProcessTree returns 0 on an empty pid list', () => {
    const winSys = getWinSys()!
    expect(winSys.killProcessTree([])).toBe(0)
  })
})
