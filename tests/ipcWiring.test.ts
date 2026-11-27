/**
 * IPC channel symmetry.
 *
 * The bug this file exists to prevent: the preload sent renderer→main commands
 * on `PushChannels.command` (`app:command`) while main listened on
 * `InvokeChannels.rendererCommand` (`app:rendererCommand`). Every command the
 * renderer sent was dropped — the Settings gear button and `focus-main` silently
 * did nothing — because nothing ties the two string constants together. This
 * test ties them.
 *
 * It scans source text rather than executing the preload, because the preload
 * only exists inside a real renderer with Electron behind it — the same reason
 * `browserContainment.test.ts` reads its sources as text.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { InvokeChannels, PushChannels } from '../src/shared/protocol'

const read = (relative: string): string => readFileSync(join(__dirname, '..', relative), 'utf8')

/** Strip comments — these files quote channel names in their prose. */
const strip = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

const invokeValues = new Set<string>(Object.values(InvokeChannels))
const pushValues = new Set<string>(Object.values(PushChannels))

interface SentChannel {
  channel: string
  method: string
}

/**
 * Every channel the preload sends or invokes, resolved through the constants.
 *
 * A literal channel is only legal where the common direction does not exist —
 * subscriptions (`ipcRenderer.on`) never appear here because they are pushed by
 * main and covered by the push-channel rule below.
 */
function preloadSentChannels(): SentChannel[] {
  const source = strip(read('src/preload/index.ts'))
  const out: SentChannel[] = []
  const pattern = /ipcRenderer\.(send|invoke)\(\s*(?:InvokeChannels\.(\w+)|'([^']+)')/g
  for (const match of source.matchAll(pattern)) {
    const [, method, key, literal] = match
    const channel = key ? (InvokeChannels as Record<string, string>)[key] : literal
    out.push({ method, channel })
  }
  return out
}

/** Every channel `registerIpc` attaches a main-process listener to. */
function mainListeners(): Set<string> {
  const source = strip(read('src/main/ipc.ts'))
  const out = new Set<string>()
  const pattern = /(?:on|fire)\(\s*(?:InvokeChannels\.(\w+)|'([^']+)')/g
  for (const match of source.matchAll(pattern)) {
    const [, key, literal] = match
    const channel = key ? (InvokeChannels as Record<string, string>)[key] : literal
    if (channel) out.add(channel)
  }
  return out
}

describe('renderer → main IPC', () => {
  it('every channel the preload sends has a main listener', () => {
    const listeners = mainListeners()
    const missing = preloadSentChannels().filter((sent) => !listeners.has(sent.channel))
    expect(
      missing.map((sent) => `${sent.method}(${sent.channel})`),
      'these channels are sent by the preload but nothing in main/ipc.ts listens'
    ).toEqual([])
  })

  it('every channel main listens on is actually sent by the preload', () => {
    const sent = new Set(preloadSentChannels().map((entry) => entry.channel))
    const orphaned = [...mainListeners()].filter((channel) => !sent.has(channel))
    expect(orphaned, 'these listeners are registered but the preload never sends them').toEqual([])
  })

  it('the preload never sends on a main → renderer push channel', () => {
    // The original bug in one assertion: `app.command` sent on PushChannels.command.
    const offenders = preloadSentChannels().filter((sent) => pushValues.has(sent.channel))
    expect(
      offenders.map((sent) => `${sent.method}(${sent.channel})`),
      'push channels travel main → renderer and must never carry a renderer request'
    ).toEqual([])
  })

  it('invoke and push channel names are disjoint', () => {
    const overlap = [...invokeValues].filter((channel) => pushValues.has(channel))
    expect(overlap).toEqual([])
  })
})
