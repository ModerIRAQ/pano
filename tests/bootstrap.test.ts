/**
 * Bootstrap is single-flight and never un-measures the canvas.
 *
 * React StrictMode (dev) invokes mount effects twice, so `App`'s
 * `void bootstrap()` fires twice at launch. `bootstrap()` was not idempotent:
 * the second call's `set()` landed after the canvas had been measured and the
 * first good layout pass had run, rebuilding every pane with `rect: null` and
 * resetting `canvas` to 0x0. Nothing re-measures without a real resize, so
 * `usePaneLayout` early-returned forever and no pane ever rendered — the
 * launch bug where the panes "never show up" until something kicks the layout.
 */
import { describe, expect, it, vi } from 'vitest'
import { defaultAppSettings, type WorkspaceRecord } from '../src/shared/types'

interface BootstrapStub {
  fetches: ReturnType<typeof vi.fn>
  resolve: () => void
}

function stubBootstrap(partial: Record<string, unknown> = {}): BootstrapStub {
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const fetches = vi.fn(async () => {
    await gate
    const workspaces: WorkspaceRecord[] = [
      { id: 1, uid: 'ws1', name: 'W', path: 'C:\\w', backgroundImagePath: '', backgroundOpacity: 1, orderIndex: 0 }
    ]
    return {
      panes: [],
      terminals: [],
      workspaces,
      settings: defaultAppSettings(),
      backgroundDataUrl: null,
      systemBackdrop: false,
      appInfo: { nativeCaption: false, dev: true, version: '0.0.0' },
      control: { running: false, port: 0, baseUrl: '' },
      plugins: { tools: [], plugins: [] },
      ...partial
    }
  })
  const g = globalThis as Record<string, unknown>
  g.window = g.window ?? {}
  Object.assign(g.window as Record<string, unknown>, { pano: { app: { bootstrap: fetches } } })
  return { fetches, resolve: release }
}

/** Fresh module graph per test: the single-flight memo lives module-scope. */
async function freshStore(): Promise<typeof import('../src/renderer/state/store').useStore> {
  vi.resetModules()
  const mod = await import('../src/renderer/state/store')
  return mod.useStore
}

describe('bootstrap', () => {
  it('absorbs a double-invoked mount effect: one fetch, state applied once', async () => {
    const stub = stubBootstrap()
    const useStore = await freshStore()

    // Exactly what StrictMode does: two calls back to back before either lands.
    const first = useStore.getState().bootstrap()
    const second = useStore.getState().bootstrap()
    stub.resolve()
    await Promise.all([first, second])

    expect(stub.fetches).toHaveBeenCalledTimes(1)
    expect(useStore.getState().ready).toBe(true)
    expect(useStore.getState().workspaces.map((w) => w.uid)).toEqual(['ws1'])
  })

  it('never un-measures a live canvas on a later re-entry', async () => {
    const stub = stubBootstrap()
    const useStore = await freshStore()

    const boot = useStore.getState().bootstrap()
    stub.resolve()
    await boot
    // What WorkspaceCanvas's ResizeObserver publishes right after the shell mounts.
    useStore.getState().setCanvas({ width: 1248, height: 792 })

    await useStore.getState().bootstrap()
    expect(stub.fetches).toHaveBeenCalledTimes(1)
    expect(useStore.getState().canvas.width).toBe(1248)
    expect(useStore.getState().canvas.height).toBe(792)
  })
})
