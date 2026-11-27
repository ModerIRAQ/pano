/**
 * The persisted keymap: the user's overrides over the factory chords.
 *
 * Lives in `keymap.json` beside `window-state.json` and `agent-state.json` —
 * Electron-only state, deliberately *not* in the settings blob (which mirrors
 * the Avalonia build field for field and travels between the two apps) and
 * not in SQLite (same reason). A keymap is per install by nature: the Avalonia
 * build has its own hands on its own keyboard.
 *
 * IO shell only; the vocabulary and the canonical form live in
 * `shared/keymap.ts`, which is what the renderer, the settings recorder and
 * the help window all read.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { effectiveKeymap } from '@shared/keymap'
import { Log } from './util/log'

export class KeymapStore {
  private overrides: Record<string, string> = {}
  private path: string
  private loadAttempted = false

  constructor(stateDir: string) {
    this.path = join(stateDir, 'keymap.json')
  }

  private ensureLoaded(): void {
    if (this.loadAttempted) return
    this.loadAttempted = true
    try {
      if (!existsSync(this.path)) return
      const parsed = JSON.parse(readFileSync(this.path, 'utf8')) as Record<string, unknown>
      if (parsed && typeof parsed === 'object') {
        for (const [id, combo] of Object.entries(parsed)) {
          if (typeof combo === 'string' && combo) this.overrides[id] = combo
        }
      }
    } catch (err) {
      // A corrupt keymap costs the customisations, never the defaults.
      Log.warn('Keymap: could not read overrides, using factory chords', err)
      this.overrides = {}
    }
  }

  /** Defaults with the user's overrides laid over them. */
  get(): Record<string, string> {
    this.ensureLoaded()
    return effectiveKeymap(this.overrides)
  }

  /** Set a chord, or pass null to drop the override back to factory. */
  set(actionId: string, combo: string | null): Record<string, string> {
    this.ensureLoaded()
    if (combo === null) delete this.overrides[actionId]
    else this.overrides[actionId] = combo
    this.save()
    return this.get()
  }

  resetAll(): Record<string, string> {
    this.overrides = {}
    this.save()
    return this.get()
  }

  private save(): void {
    try {
      writeFileSync(this.path, JSON.stringify(this.overrides, null, 2), 'utf8')
    } catch (err) {
      Log.warn('Keymap: could not persist overrides', err)
    }
  }
}
