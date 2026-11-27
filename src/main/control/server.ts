/**
 * Local control API, ported from `Services/AppControlServer.cs`.
 *
 * A raw TCP HTTP/1.1 server bound to loopback. `http.Server` is deliberately
 * avoided: on Windows it needs a URL ACL reservation, which requires admin.
 *
 * Security pipeline, in order — the order matters:
 *   1. malformed / oversize        -> 400   (before auth, so a parser bug is
 *                                               not reported as an auth failure)
 *   2. non-loopback `Origin`       -> 403   (before auth: CSRF / DNS rebinding)
 *   3. missing/incorrect bearer    -> 401   (constant-time compare)
 *
 * The token is 32 CSPRNG bytes, stored DPAPI-protected, and possession of it is
 * equivalent to local code execution — which is exactly why it is required.
 */
import { createServer, type Socket } from 'node:net'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { app } from 'electron'
import { Log } from '../util/log'
import { loadProtected, saveProtected } from '../util/secureStorage'

const DEFAULT_PORT = 7899
const MAX_HEADER_BYTES = 32 * 1024
const MAX_BODY_BYTES = 1_000_000
const TOKEN_FILE = 'control-token.txt'
const REQUEST_TIMEOUT_MS = 15_000

export interface ControlRequest {
  method: string
  path: string
  query: URLSearchParams
  body: Record<string, unknown>
}

export type ControlHandler = (req: ControlRequest) => Promise<Record<string, unknown> | null>

export interface ControlServerStatus {
  running: boolean
  port: number
  token: string
  baseUrl: string
}

function generateToken(): string {
  return randomBytes(32).toString('base64url')
}

function isLocalhostOrigin(origin: string): boolean {
  try {
    const url = new URL(origin)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
    const host = url.hostname.toLowerCase()
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]'
  } catch {
    return false
  }
}

export function controlPort(): number {
  const env = Number(process.env.PANO_CONTROL_PORT)
  return Number.isInteger(env) && env > 0 ? env : DEFAULT_PORT
}

export class ControlServer {
  private server: ReturnType<typeof createServer> | null = null
  private boundPort: number | null = null
  private token = ''
  private handlers = new Map<string, { method: string; handler: ControlHandler }>()

  constructor(storageDir: string) {
    // The token directory is resolved by SecureStorage at startup; the server
    // only reads through it.
    void storageDir
    this.token = this.loadOrCreateToken()
  }

  private loadOrCreateToken(): string {
    // `PANO_CONTROL_TOKEN` pins the bearer token so the control API can be
    // scripted during development. Ignored in a packaged build, so a shipped
    // app can never be talked into a predictable token.
    const override = process.env.PANO_CONTROL_TOKEN
    if (override && override.length >= 32 && !app.isPackaged) {
      Log.info('Control: using the token pinned by PANO_CONTROL_TOKEN')
      return override
    }

    const existing = loadProtected(TOKEN_FILE)
    if (existing && existing.length >= 32) return existing
    const fresh = generateToken()
    if (saveProtected(TOKEN_FILE, fresh)) return fresh
    Log.warn(
      'Control: generated a new bearer token but could not persist it; it is valid for this session only.'
    )
    return fresh
  }

  route(method: string, path: string, handler: ControlHandler): void {
    this.handlers.set(`${method} ${path}`, { method, handler })
  }

  get port(): number {
    return this.boundPort ?? controlPort()
  }

  get bearerToken(): string {
    return this.token
  }

  status(): ControlServerStatus {
    const port = this.port
    return {
      running: this.server !== null,
      port,
      token: this.token,
      baseUrl: `http://127.0.0.1:${port}`
    }
  }

  /**
   * Bind the preferred port, or the next few if they are taken. The Release and
   * Debug builds of Pano both default to the same port, so a user running one
   * while developing the other would otherwise silently lose the control API —
   * and losing it to a port clash is not a failure worth surfacing loudly.
   *
   * Resolves once the socket is listening (or has given up), so a caller that
   * reads `port` immediately cannot race the bind and get another instance's.
   */
  start(): Promise<boolean> {
    const preferred = controlPort()
    const candidates = [preferred, ...Array.from({ length: 8 }, (_, i) => preferred + 1 + i)]

    const attempt = (index: number): Promise<boolean> =>
      new Promise((resolve) => {
        const port = candidates[index]
        const server = createServer((socket) => void this.handleConnection(socket))
        server.on('error', (err) => {
          Log.warn(`Control server could not bind port ${port}: ${err.message}`)
          try {
            server.close()
          } catch {
            /* never listened */
          }
          if (index + 1 < candidates.length) void attempt(index + 1).then(resolve)
          else {
            Log.warn('Control server: no free port in the candidate range')
            resolve(false)
          }
        })
        server.listen(port, '127.0.0.1', () => {
          this.server = server
          this.boundPort = port
          Log.info(
            port === preferred
              ? `Control server listening on http://127.0.0.1:${port}`
              : `Control server listening on http://127.0.0.1:${port} (preferred ${preferred} was in use)`
          )
          resolve(true)
        })
      })

    return attempt(0)
  }

  stop(): void {
    try {
      this.server?.close()
    } catch {
      /* already closed */
    }
    this.server = null
    this.boundPort = null
  }

  /**
   * Read one request off the socket, then handle it.
   *
   * The read is event-driven rather than a `for await` over the socket on
   * purpose: breaking out of a socket's async iterator calls its `return()`,
   * which *destroys* the socket — so the `break` that says "headers are
   * complete" silently tears down the connection before a response can be
   * written. Accumulating on `data` and resolving on completion keeps the socket
   * open for `respond`.
   */
  private readRequest(socket: Socket): Promise<Buffer> {
    return new Promise((resolve) => {
      const chunks: Buffer[] = []
      let size = 0
      let settled = false

      const finish = (): void => {
        if (settled) return
        settled = true
        socket.off('data', onData)
        socket.off('end', onEnd)
        socket.off('error', onEnd)
        socket.off('close', onEnd)
        resolve(Buffer.concat(chunks))
      }

      const onData = (chunk: Buffer): void => {
        chunks.push(chunk)
        size += chunk.length
        if (size > MAX_HEADER_BYTES + MAX_BODY_BYTES) {
          finish()
          return
        }
        const all = Buffer.concat(chunks)
        const headerEnd = all.indexOf('\r\n\r\n')
        if (headerEnd < 0) {
          // No terminator yet. Once more than a header block's worth has arrived
          // without one, the client is not sending HTTP — stop buffering.
          if (all.length > MAX_HEADER_BYTES) finish()
          return
        }
        const parsed = parseContentLength(all.subarray(0, headerEnd).toString('ascii'))
        // Refuse a bad or oversized declaration now, rather than waiting for a
        // body that should never have been accepted.
        if (parsed.kind === 'malformed' || parsed.kind === 'too-large') {
          finish()
          return
        }
        if (all.length - (headerEnd + 4) >= parsed.length) finish()
      }

      const onEnd = (): void => finish()
      // A client that hangs up mid-request is normal; report what we have.
      const onClose = (): void => finish()

      socket.on('data', onData)
      socket.on('end', onEnd)
      socket.on('error', onEnd)
      socket.on('close', onClose)
    })
  }

  private async handleConnection(socket: Socket): Promise<void> {
    socket.setTimeout(REQUEST_TIMEOUT_MS)
    socket.setNoDelay(true)
    // A request/response protocol must be able to answer a client that has
    // half-closed (sent its request, then FIN). Node ends the socket's write
    // side automatically on FIN unless this is set, so without it a truncated
    // request gets no error response at all.
    socket.allowHalfOpen = true

    try {
      const all = await this.readRequest(socket)
      const headerEnd = all.indexOf('\r\n\r\n')

      if (headerEnd < 0) {
        this.respond(socket, 400, { error: 'bad request' })
        Log.info('Control request rejected: 400 malformed or oversize request.')
        return
      }

      const lines = all.subarray(0, headerEnd).toString('ascii').split('\r\n')
      // "GET /path HTTP/1.1" is three parts; two (HTTP/0.9) and four-plus are
      // malformed. Count them rather than destructuring, because the version
      // is present on every real request and rejecting it rejects everything.
      const parts = (lines[0] ?? '').split(' ')
      if (parts.length < 2 || parts.length > 3) {
        this.respond(socket, 400, { error: 'bad request' })
        Log.info('Control request rejected: 400 malformed request line.')
        return
      }
      const [method, target] = parts

      const headers = new Map<string, string>()
      for (const line of lines.slice(1)) {
        const colon = line.indexOf(':')
        if (colon <= 0) {
          this.respond(socket, 400, { error: 'bad request' })
          return
        }
        headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim())
      }

      const headerText = all.subarray(0, headerEnd).toString('ascii')
      if (headerText.length > MAX_HEADER_BYTES) {
        this.respond(socket, 400, { error: 'bad request' })
        Log.info('Control request rejected: 400 header block too large.')
        return
      }

      const declared = parseContentLength(headerText)
      if (declared.kind === 'malformed') {
        this.respond(socket, 400, { error: 'bad request' })
        Log.info('Control request rejected: 400 malformed Content-Length.')
        return
      }
      if (declared.kind === 'too-large') {
        this.respond(socket, 400, { error: 'bad request' })
        Log.info(`Control request rejected: 400 body of ${declared.length} bytes exceeds the cap.`)
        return
      }

      const bodyRaw = all.subarray(headerEnd + 4, headerEnd + 4 + declared.length).toString('utf8')
      // A body shorter than the declared length is truncated, however the read
      // ended — EOF, or the oversize cap. It is not a valid request either way.
      if (bodyRaw.length < declared.length) {
        this.respond(socket, 400, { error: 'bad request' })
        Log.info('Control request rejected: 400 truncated body.')
        return
      }

      const origin = headers.get('origin')
      if (origin && !isLocalhostOrigin(origin)) {
        this.respond(socket, 403, { error: 'origin not allowed' })
        Log.warn(`Control request rejected: 403 origin not allowed (${origin}).`)
        return
      }

      if (!this.authorize(headers.get('authorization'))) {
        this.respond(socket, 401, { error: 'unauthorized' }, {
          'WWW-Authenticate': 'Bearer realm="pano-control", charset="UTF-8"'
        })
        Log.info(`Control request rejected: 401 unauthorized ${method} ${target}.`)
        return
      }

      const url = new URL(target, `http://127.0.0.1:${this.port}`)
      const route = this.handlers.get(`${method} ${url.pathname}`)
      if (!route) {
        this.respond(socket, 404, { error: 'not found' })
        Log.info(`Control ${method} ${url.pathname} -> 404.`)
        return
      }

      let body: Record<string, unknown> = {}
      if (bodyRaw.trim()) {
        try {
          body = JSON.parse(bodyRaw) as Record<string, unknown>
        } catch {
          this.respond(socket, 400, { error: 'bad request' })
          return
        }
      }

      const result = await route.handler({
        method,
        path: url.pathname,
        query: url.searchParams,
        body
      })
      if (result === null) {
        this.respond(socket, 404, { error: 'not found' })
        Log.info(`Control ${method} ${url.pathname} -> 404.`)
        return
      }
      this.respond(socket, 200, result)
      Log.info(`Control ${method} ${url.pathname} -> 200.`)
    } catch (err) {
      Log.debug('Control: connection failed', err)
      try {
        this.respond(socket, 400, { error: 'bad request' })
      } catch {
        socket.destroy()
      }
    }
  }

  private authorize(header: string | undefined): boolean {
    if (!header) return false
    const prefix = 'bearer '
    if (!header.toLowerCase().startsWith(prefix)) return false
    const presented = Buffer.from(header.slice(prefix.length).trim(), 'utf8')
    const expected = Buffer.from(this.token, 'utf8')
    try {
      return presented.length === expected.length && timingSafeEqual(presented, expected)
    } finally {
      presented.fill(0)
    }
  }

  private respond(
    socket: Socket,
    status: number,
    payload: unknown,
    extraHeaders: Record<string, string> = {}
  ): void {
    const body = Buffer.from(JSON.stringify(payload ?? {}), 'utf8')
    const head = [
      `HTTP/1.1 ${status} ${statusText(status)}`,
      'Content-Type: application/json; charset=utf-8',
      `Content-Length: ${body.length}`,
      'Cache-Control: no-store',
      ...Object.entries(extraHeaders).map(([k, v]) => `${k}: ${v}`),
      'Connection: close',
      '',
      ''
    ].join('\r\n')
    // Head and body must go out in a single write. Calling `end(head)` and then
    // `write(body)` starts closing the socket before the body is handed over, so
    // the response arrives truncated and the client sees a connection reset —
    // which is exactly what a 200 with no payload looks like from the outside.
    try {
      socket.end(Buffer.concat([Buffer.from(head, 'ascii'), body]))
    } catch {
      socket.destroy()
    }
  }
}

/**
   * Classify the `Content-Length` header.
   *
   * The distinction between "absent" and "malformed" matters: a request with no
   * body is fine, but a `Content-Length` that is not a number must be refused
   * *immediately*. Waiting to find out means either buffering a body that was
   * never going to be legitimate, or answering only after the client gives up.
   */
type ContentLength =
  | { kind: 'absent'; length: 0 }
  | { kind: 'ok'; length: number }
  | { kind: 'malformed' }
  | { kind: 'too-large'; length: number }

function parseContentLength(headerText: string): ContentLength {
  const match = /^content-length:[ \t]*(\d+)[ \t]*$/im.exec(headerText)
  if (!match) {
    // Distinguish "no header" from "a header that is not a number".
    return /^content-length\s*:/im.test(headerText) ? { kind: 'malformed' } : { kind: 'absent', length: 0 }
  }
  const length = Number(match[1])
  if (!Number.isSafeInteger(length)) return { kind: 'malformed' }
  if (length > MAX_BODY_BYTES) return { kind: 'too-large', length }
  return { kind: 'ok', length }
}

function statusText(status: number): string {
  switch (status) {
    case 200:
      return 'OK'
    case 400:
      return 'Bad Request'
    case 401:
      return 'Unauthorized'
    case 403:
      return 'Forbidden'
    case 404:
      return 'Not Found'
    default:
      return 'Error'
  }
}