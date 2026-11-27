/**
 * Notification gating.
 *
 * The rules are a small truth table — settings gate the event group, window
 * focus gates the interruption — and the whole point of keeping `shouldNotify`
 * pure is that the table can be asserted instead of clicked through. A toast
 * that fires while the user is watching the window is the specific failure this
 * guards against; so is the reverse, a dropped notice for something that
 * happened in the background.
 */
import { describe, expect, it } from 'vitest'
import { shouldNotify, type NotifyKey } from '../src/main/notifications'

const ALL_ON = {
  notificationsEnabled: true,
  notifyOnAgentDone: true,
  notifyOnErrors: true,
  notifyOnUpdate: true
}

const focused = { focused: true, visible: true }
const blurred = { focused: false, visible: true }
const hidden = { focused: false, visible: false }

describe('shouldNotify', () => {
  it('never interrupts while the window is focused and visible', () => {
    for (const key of ['agent', 'errors', 'update'] as NotifyKey[]) {
      expect(shouldNotify(key, ALL_ON, focused, true)).toBe(false)
    }
  })

  it('fires when the window is unfocused or hidden', () => {
    expect(shouldNotify('agent', ALL_ON, blurred, true)).toBe(true)
    expect(shouldNotify('errors', ALL_ON, hidden, true)).toBe(true)
    expect(shouldNotify('update', ALL_ON, hidden, true)).toBe(true)
  })

  it('honours each group toggle independently', () => {
    const noAgent = { ...ALL_ON, notifyOnAgentDone: false }
    expect(shouldNotify('agent', noAgent, blurred, true)).toBe(false)
    expect(shouldNotify('errors', noAgent, blurred, true)).toBe(true)
    expect(shouldNotify('update', noAgent, blurred, true)).toBe(true)

    const noErrors = { ...ALL_ON, notifyOnErrors: false }
    expect(shouldNotify('errors', noErrors, blurred, true)).toBe(false)

    const noUpdates = { ...ALL_ON, notifyOnUpdate: false }
    expect(shouldNotify('update', noUpdates, blurred, true)).toBe(false)
  })

  it('the master switch wins over every group toggle', () => {
    const masterOff = { ...ALL_ON, notificationsEnabled: false }
    for (const key of ['agent', 'errors', 'update'] as NotifyKey[]) {
      expect(shouldNotify(key, masterOff, blurred, true)).toBe(false)
    }
  })

  it('fires nothing on a platform without notification support', () => {
    for (const key of ['agent', 'errors', 'update'] as NotifyKey[]) {
      expect(shouldNotify(key, ALL_ON, blurred, false)).toBe(false)
    }
  })
})
