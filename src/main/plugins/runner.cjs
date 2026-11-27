/**
 * Plugin runner — the code that executes inside each `utilityProcess`.
 *
 * Kept in its own file so the host never imports it (and therefore never leaks
 * it into the main bundle): it is spawned by path, with the plugin's entry
 * module passed as argv[2].
 */
const { parentPort } = require('node:worker_threads') as {
  parentPort: { on: (e: string, cb: (m: unknown) => void); postMessage: (m: unknown) => void } | null
}

// In a utilityProcess Electron exposes the message channel as `process.parentPort`;
// under a plain worker thread it is `parentPort`.
const channel = process.parentPort ?? parentPort

if (!channel) {
  throw new Error('pano plugin runner: no message channel available')
}

type Handlers = Record<string, (args: Record<string, unknown>) => unknown | Promise<unknown>>

let handlers: Handlers = {}
const entry = process.argv[2]

function reply(id: string, payload: unknown): void {
  channel.postMessage({ type: 'result', id, payload })
}

channel.on('message', (message: unknown) => {
  const msg = message as { type?: string; id?: string; tool?: string; args?: Record<string, unknown> }

  if (msg.type === 'activate') {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const mod = require(entry) as { activate?: (rpc: unknown) => Handlers }
      handlers =
        mod.activate?.({
          invoke: (name: string, args: Record<string, unknown>) => handlers[name]?.(args) ?? null
        }) ?? {}
      reply(msg.id ?? 'activate', { success: true })
    } catch (err) {
      reply(msg.id ?? 'activate', { success: false, error: (err as Error).message })
    }
    return
  }

  if (msg.type === 'invoke') {
    const handler = handlers[msg.tool ?? '']
    if (!handler) {
      reply(msg.id ?? 'invoke', { success: false, error: `unknown tool '${msg.tool}'` })
      return
    }
    Promise.resolve()
      .then(() => handler(msg.args ?? {}))
      .then((output) =>
        reply(msg.id ?? 'invoke', { success: true, output: output === undefined ? null : String(output) })
      )
      .catch((err: Error) => reply(msg.id ?? 'invoke', { success: false, error: err.message }))
    return
  }

  if (msg.type === 'deactivate') process.exit(0)
})

