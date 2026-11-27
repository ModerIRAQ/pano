/**
 * Plugin host.
 *
 * The Avalonia build loaded plugins into the app process (`PluginHost.cs`). In
 * Electron we can do better: each plugin runs in its own `utilityProcess`, a
 * real child process with its own V8 isolate and no access to Electron or Node
 * APIs beyond the narrow RPC surface we hand it. A plugin that segfaults,
 * leaks or calls `process.exit` takes down only itself.
 *
 * A plugin is a directory under `%APPDATA%/Pano/plugins/<id>/` containing
 * `pano-plugin.json`:
 *
 *   { "id": "example", "name": "Example", "version": "1.0.0",
 *     "entry": "index.js",
 *     "tools": [ { "name": "hello", "description": "…",
 *                  "parameterSchemaJson": "{\"type\":\"object\",\"properties\":{}}" } ] }
 *
 * `index.js` is a CommonJS module exporting `activate(rpc)` and optionally
 * `deactivate()`. `rpc` exposes `invoke(name, args)`.
 */
import { readdirSync, readFileSync, existsSync, type Dirent } from 'node:fs'
import { join } from 'node:path'
import type { UtilityProcess } from 'electron'
import type { PluginInvocationResult, PluginManifest, PluginTool } from '../../shared/types'
import { Log } from '../util/log'

const INVOKE_TIMEOUT_MS = 20_000

interface LoadedPlugin {
  manifest: PluginManifest
  entryPath: string
  process: UtilityProcess | null
}

export class PluginHost {
  private plugins: LoadedPlugin[] = []
  private factory: (entryPath: string) => UtilityProcess
  private rpcCounter = 0
  private pending = new Map<
    string,
    { resolve: (value: PluginInvocationResult) => void; timer: NodeJS.Timeout }
  >()

  constructor(
    private pluginsDir: string,
    factory: (entryPath: string) => UtilityProcess
  ) {
    this.factory = factory
  }

  /** Discover, validate and start every plugin. Never throws. */
  async loadAll(): Promise<void> {
    this.plugins = []
    if (!existsSync(this.pluginsDir)) {
      Log.info(`PluginHost: no plugin directory at ${this.pluginsDir}`)
      return
    }
    let entries: Dirent[] = []
    try {
      entries = readdirSync(this.pluginsDir, { withFileTypes: true })
    } catch (err) {
      Log.warn('PluginHost: could not read the plugin directory', err)
      return
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const manifestPath = join(this.pluginsDir, entry.name, 'pano-plugin.json')
      if (!existsSync(manifestPath)) continue
      try {
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as PluginManifest
        if (!manifest?.id || !manifest?.entry) throw new Error('manifest is missing id or entry')
        const entryPath = join(this.pluginsDir, entry.name, manifest.entry)
        if (!existsSync(entryPath)) throw new Error(`entry not found: ${manifest.entry}`)
        const loaded: LoadedPlugin = { manifest, entryPath, process: null }
        this.plugins.push(loaded)
        this.startPlugin(loaded)
      } catch (err) {
        Log.warn(`PluginHost: skipping plugin '${entry.name}'`, err)
      }
    }
    Log.info(`PluginHost: ${this.plugins.length} plugin(s) loaded`)
  }

  private startPlugin(plugin: LoadedPlugin): void {
    try {
      const child = this.factory(plugin.entryPath)
      child.on('message', (message: unknown) => this.handleMessage(message))
      child.on('exit', (code: number) => {
        Log.warn(`PluginHost: '${plugin.manifest.id}' exited with code ${code}`)
        plugin.process = null
        // Fail every in-flight call so the agent gets a result, not a hang.
        for (const [id, entry] of this.pending) {
          clearTimeout(entry.timer)
          entry.resolve({ success: false, output: null, error: `plugin '${plugin.manifest.id}' exited` })
          this.pending.delete(id)
        }
      })
      child.postMessage({ type: 'activate', id: `init-${plugin.manifest.id}` })
      plugin.process = child
    } catch (err) {
      Log.error(`PluginHost: could not start '${plugin.manifest.id}'`, err)
      plugin.process = null
    }
  }

  private handleMessage(message: unknown): void {
    const msg = message as { type?: string; id?: string; payload?: unknown }
    if (!msg || msg.type !== 'result' || !msg.id) return
    const entry = this.pending.get(msg.id)
    if (!entry) return
    clearTimeout(entry.timer)
    this.pending.delete(msg.id)
    const payload = (msg.payload ?? {}) as Partial<PluginInvocationResult>
    entry.resolve({
      success: payload.success !== false,
      output: payload.output ?? null,
      error: payload.error ?? null
    })
  }

  getTools(): PluginTool[] {
    const out: PluginTool[] = []
    for (const plugin of this.plugins) {
      for (const tool of plugin.manifest.tools ?? []) {
        if (!tool?.name) continue
        out.push({
          name: tool.name,
          description: tool.description ?? '',
          parameterSchemaJson: tool.parameterSchemaJson ?? '{"type":"object","properties":{}}'
        })
      }
    }
    return out
  }

  get names(): string[] {
    return this.plugins.map((p) => `${p.manifest.name} v${p.manifest.version}`)
  }

  hasTool(name: string): boolean {
    return this.getTools().some((t) => t.name === name)
  }

  getTool(name: string): PluginTool | undefined {
    return this.getTools().find((t) => t.name === name)
  }

  async invoke(name: string, args: Record<string, unknown>): Promise<PluginInvocationResult> {
    const plugin = this.plugins.find((p) => (p.manifest.tools ?? []).some((t) => t.name === name))
    if (!plugin) return { success: false, output: null, error: `Unknown tool: ${name}` }
    if (!plugin.process) {
      return { success: false, output: null, error: `Plugin '${plugin.manifest.id}' is not running` }
    }

    const id = `rpc-${++this.rpcCounter}`
    const payload = await new Promise<PluginInvocationResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        resolve({
          success: false,
          output: null,
          error: `plugin tool '${name}' timed out after ${INVOKE_TIMEOUT_MS}ms`
        })
      }, INVOKE_TIMEOUT_MS)
      this.pending.set(id, { resolve, timer })
      plugin.process!.postMessage({ type: 'invoke', id, tool: name, args })
    })
    return payload
  }

  async dispose(): Promise<void> {
    for (const plugin of this.plugins) {
      try {
        plugin.process?.postMessage({ type: 'deactivate' })
        plugin.process?.kill()
      } catch {
        /* already gone */
      }
      plugin.process = null
    }
    this.plugins = []
  }
}
