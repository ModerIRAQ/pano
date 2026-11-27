/**
 * Destructive-command policy.
 *
 * The two-tier contract matters more than any individual pattern: `deny` is
 * unconditional (turning confirmations off must not unlock a fork bomb), and
 * `confirm` gates on `settings.confirmDestructiveCommands`.
 */
import { describe, expect, it } from 'vitest'
import {
  evaluate,
  isDestructiveCommand,
  isDestructiveSubmission
} from '../src/main/policies/commandPolicy'

describe('unconditional denials', () => {
  const DENIED = [
    ['a bash fork bomb', ':(){ :|:& };:'],
    ['rm -rf on the filesystem root', 'rm -rf /'],
    ['rm -rf with a wildcard root', 'rm -rf /*'],
    ['deleting System32', 'Remove-Item -Recurse -Force C:\\Windows\\System32'],
    ['formatting a disk', 'format C: /q'],
    ['diskpart clean', 'diskpart\nselect disk 0\nclean all'],
    ['raw disk write', 'dd if=/dev/zero of=/dev/sda'],
    ['disabling antivirus', 'Set-MpPreference -DisableRealtimeMonitoring $true'],
    ['turning the firewall off', 'netsh advfirewall set allprofiles state off'],
    ['deleting shadow copies', 'vssadmin delete shadows /all /quiet'],
    ['breaking the boot configuration', 'bcdedit /set {default} recoveryenabled no']
  ] as const

  for (const [name, command] of DENIED) {
    it(`refuses ${name}`, () => {
      const verdict = evaluate(command)
      expect(verdict.isDenied).toBe(true)
      expect(verdict.reason).not.toBe('')
    })
  }
})

describe('commands that require confirmation', () => {
  const CONFIRMED = [
    ['recursive force delete', 'rm -rf ./build'],
    ['PowerShell recursive delete', 'Remove-Item -Recurse -Force ./dist'],
    ['rd with /s', 'rd build /s /q'],
    ['bulk wildcard delete', 'del *.log'],
    ['git force push', 'git push --force origin main'],
    ['git reset --hard', 'git reset --hard HEAD~3'],
    ['git clean with force', 'git clean -fd'],
    ['killing a process', 'taskkill /F /IM chrome.exe'],
    ['stopping a service', 'Stop-Service spooler'],
    ['registry write', 'reg add HKLM\\Software\\Test /v x /d 1'],
    ['taking ownership', 'takeown /F .\\file'],
    ['publishing a package', 'npm publish'],
    ['pip install into the system interpreter', 'pip install requests'],
    ['reading an SSH key', 'cat ~/.ssh/id_rsa'],
    ['clearing shell history', 'history -c'],
    ['escalating privileges', 'sudo systemctl restart nginx'],
    ['dropping a table', 'psql -c "DROP TABLE users"']
  ] as const

  for (const [name, command] of CONFIRMED) {
    it(`flags ${name} for confirmation but does not refuse it`, () => {
      const verdict = evaluate(command)
      expect(verdict.isDenied).toBe(false)
      expect(verdict.requiresConfirmation).toBe(true)
    })
  }
})

describe('ordinary commands', () => {
  const ALLOWED = [
    'ls -la',
    'git status',
    'npm install',
    'git push origin main',
    'cargo build --release',
    'Write-Output hello',
    'rm ./notes.txt',
    'echo done > out.txt',
    'Get-ChildItem -Path .',
    'python -m pytest tests'
  ]

  for (const command of ALLOWED) {
    it(`allows ${command}`, () => {
      expect(evaluate(command)).toEqual({ isDenied: false, requiresConfirmation: false, reason: '' })
      expect(isDestructiveCommand(command)).toBe(false)
    })
  }

  it('allows an empty command', () => {
    expect(evaluate('').requiresConfirmation).toBe(false)
    expect(evaluate('   ').requiresConfirmation).toBe(false)
  })
})

describe('multi-line and chained scripts', () => {
  it('inspects every line, not just the first', () => {
    const verdict = evaluate('cd /tmp\nrm -rf ./cache')
    expect(verdict.requiresConfirmation).toBe(true)
  })

  it('sees through line continuations', () => {
    const verdict = evaluate('rm -rf \\\n  ./node_modules')
    expect(verdict.requiresConfirmation).toBe(true)
  })

  it('sees through a PowerShell prompt character', () => {
    expect(evaluate('PS> Remove-Item -Recurse ./build').requiresConfirmation).toBe(true)
  })

  it('does not get fooled by a deny hidden on a later line', () => {
    expect(evaluate('echo hi\nrm -rf /').isDenied).toBe(true)
  })

  it('ignores leading whitespace', () => {
    expect(evaluate('    rm -rf ./out').requiresConfirmation).toBe(true)
  })
})

describe('type_in_terminal submissions', () => {
  it('treats plain text as safe', () => {
    expect(isDestructiveSubmission('how do I list files?')).toBe(false)
  })

  it('flags text that itself contains a destructive command', () => {
    expect(isDestructiveSubmission('rm -rf ./x')).toBe(true)
  })

  it('flags a destructive command on any line of a multi-line paste', () => {
    expect(isDestructiveSubmission('first line\nsecond line\ngit push --force')).toBe(true)
  })

  it('flags a fork bomb submitted as text', () => {
    expect(isDestructiveSubmission(':(){ :|:& };:')).toBe(true)
  })

  it('handles CRLF line endings', () => {
    expect(isDestructiveSubmission('one\r\nshutdown /s\r\n')).toBe(true)
  })

  it('treats empty text as safe', () => {
    expect(isDestructiveSubmission('')).toBe(false)
  })
})

describe('normalisation does not create false negatives', () => {
  it('still denies a deny that is surrounded by noise', () => {
    expect(evaluate('# cleanup\nrm -rf /\n# done').isDenied).toBe(true)
  })

  it('collapses internal whitespace runs', () => {
    expect(evaluate('rm    -rf    ./build').requiresConfirmation).toBe(true)
  })
})
describe('regressions that were reachable without a prompt', () => {
  /*
   * Both of these were found by diffing against the Avalonia `CommandPolicy`,
   * which had the coverage and the port did not. They are here because the whole
   * point of the policy is that an unconfirmed command is one the user did not
   * mean to run.
   */

  it('confirms a forced push expressed as a refspec', () => {
    // `+main` is git's own documented shorthand for a forced push.
    for (const cmd of [
      'git push origin +main',
      'git push +main',
      'git push origin main --force',
      'git push --force-with-lease origin main'
    ]) {
      expect(evaluate(cmd).requiresConfirmation, cmd).toBe(true)
    }
  })

  it('does not confirm an ordinary push', () => {
    for (const cmd of ['git push origin main', 'git push', 'git push --tags']) {
      expect(evaluate(cmd).requiresConfirmation, cmd).toBe(false)
    }
  })

  it('confirms a recursive delete with no wildcard on the line', () => {
    for (const cmd of ['del /q C:\\logs', 'del /s build', 'erase /s C:\\tmp\\out']) {
      expect(evaluate(cmd).requiresConfirmation, cmd).toBe(true)
    }
  })

  it('still confirms a wildcard delete', () => {
    for (const cmd of ['del *.log', 'Remove-Item .\\cache\\*']) {
      expect(evaluate(cmd).requiresConfirmation, cmd).toBe(true)
    }
  })

  it('does not confirm deleting a single named file', () => {
    // `/f` alone is a force, not a bulk operation, so it stays out of the rule.
    for (const cmd of ['del notes.txt', 'del /f notes.txt']) {
      expect(evaluate(cmd).requiresConfirmation, cmd).toBe(false)
    }
  })
})