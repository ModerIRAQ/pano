/**
 * Tool-definition validation.
 *
 * The properties that matter are that a *runnable* tool is never reported broken,
 * and that the renderer's button state and main's refusal message come from the
 * same rules — a disagreement between them would either enable a button that
 * errors, or disable one that works.
 */
import { describe, expect, it } from 'vitest'
import { duplicateToolNames, isValidTool, validateTool } from '../src/shared/toolValidation'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'

const good = {
  name: 'my-tool',
  command: 'my-tool --interactive',
  workingDirectory: '',
  shell: '',
  launchDirectly: true
}

describe('validateTool', () => {
  it('accepts a complete tool', () => {
    expect(validateTool(good)).toBeNull()
    expect(isValidTool(good)).toBe(true)
  })

  it('requires a name', () => {
    expect(validateTool({ ...good, name: '' })).toBe('Enter a tool name.')
    expect(validateTool({ ...good, name: '   ' })).toBe('Enter a tool name.')
  })

  it('requires a command', () => {
    expect(validateTool({ ...good, command: '' })).toBe('Enter a command.')
    expect(validateTool({ ...good, command: '  \n ' })).toBe('Enter a command.')
  })

  it('treats a missing working directory as "the workspace", not an error', () => {
    // The overwhelmingly common case: no directory set at all.
    expect(validateTool({ ...good, workingDirectory: '' })).toBeNull()
  })

  it('rejects a working directory that does not exist', () => {
    const err = validateTool({ ...good, workingDirectory: 'C:\\definitely\\not\\a\\real\\dir' }, existsSync)
    expect(err).toBe('The working directory does not exist.')
  })

  it('accepts a working directory that does exist', () => {
    expect(validateTool({ ...good, workingDirectory: homedir() }, existsSync)).toBeNull()
  })

  it('does not require a shell, because blank means auto-select', () => {
    expect(validateTool({ ...good, shell: '' })).toBeNull()
  })

  it('reports the first problem only, so the message is actionable', () => {
    // Both name and command are empty: fixing them one at a time is the point.
    expect(validateTool({ ...good, name: '', command: '' })).toBe('Enter a tool name.')
  })
})

describe('duplicateToolNames', () => {
  it('finds names that differ only in case', () => {
    const dupes = duplicateToolNames([
      { ...good, name: 'Claude' },
      { ...good, name: 'claude' }
    ])
    expect(dupes).toEqual(['claude'])
  })

  it('ignores blank names, which are already reported by validateTool', () => {
    expect(duplicateToolNames([{ ...good, name: '' }, { ...good, name: '' }])).toEqual([])
  })

  it('is empty for distinct names', () => {
    expect(
      duplicateToolNames([
        { ...good, name: 'a' },
        { ...good, name: 'b' }
      ])
    ).toEqual([])
  })
})
describe('the injected directory probe', () => {
  it('is what lets the renderer and main share one rule table', () => {
    const missing = 'C:\\definitely\\not\\a\\real\\dir'
    // No probe: the renderer cannot touch the filesystem, so it cannot claim a
    // directory is missing — but it still catches an empty name or command.
    expect(validateTool({ ...good, workingDirectory: missing })).toBeNull()
    expect(validateTool({ ...good, workingDirectory: missing }, () => false)).toBe(
      'The working directory does not exist.'
    )
    expect(validateTool({ ...good, workingDirectory: missing }, () => true)).toBeNull()
  })

  it('is never consulted for an empty directory', () => {
    let called = false
    validateTool({ ...good, workingDirectory: '' }, (d) => {
      called = true
      return false
    })
    expect(called).toBe(false)
  })
})