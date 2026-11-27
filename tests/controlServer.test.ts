/**
 * Control API.
 *
 * Tested over a real loopback socket rather than by calling the handler
 * directly, because the things worth protecting here are all in the HTTP layer:
 * the rejection *order* (origin before auth, malformed before both), the
 * constant-time token compare, and the header/body caps. Calling handlers
 * directly would skip every one of them.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { ControlServer, controlPort } from '../src/main/control/server'
import type { ControlHandler } from '../src/main/control/server'

const servers: ControlServer[] = []
const dirs: string[] = []

afterEach(() => {
  for (const server of servers.splice(0)) server.stop()
  for (const dir of dirs.splice(0)) {
    // The token file and its WAL sidecars hold a file lock on Windows.
    for (const suffix of ['', '-wal', '-shm']) {
      rmSync(join(dir, `control-token.txt${suffix}`), { force: true })
    }
    rmSync(dir, { recursive: true, force: true })
  }
})

interface Harness {
  server: ControlServer
  port: number
  token: string
}

let portCounter = 26000

/** A server on its own free port, with GET and POST routes. */
async function startServer(
  handler: ControlHandler = async () => ({ ok: true })
): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), 'pano-control-'))
  dirs.push(dir)
  process.env.PANO_CONTROL_PORT = String(portCounter++)
  const server = new ControlServer(dir)
  server.route('GET', '/ping', handler)
  server.route('POST', '/ping', handler)
  // Awaited, so `port` cannot race the bind and hand back another instance's.
  expect(await server.start()).toBe(true)
  servers.push(server)
  return { server, port: server.port, token: server.bearerToken }
}

function url(port: number, path: string): string {
  return `http://127.0.0.1:${port}${path}`
}

/** Raw socket write, so genuinely malformed bytes can be sent. */
function raw(port: number, payload: string, settleMs = 1500): Promise<{ status: number | null; text: string }> {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1', () => socket.write(payload))
    let text = ''
    let done = false
    const finish = (): void => {
      if (done) return
      done = true
      const match = /^HTTP\/1\.1 (\d{3})/.exec(text)
      resolve({ status: match ? Number(match[1]) : null, text })
    }
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => {
      text += chunk
    })
    socket.on('close', finish)
    socket.on('error', finish)
    setTimeout(() => {
      socket.destroy()
      finish()
    }, settleMs)
  })
}

describe('bearer token', () => {
  it('is 32 CSPRNG bytes, base64url encoded', async () => {
    const { token } = await startServer()
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(Buffer.from(token, 'base64url')).toHaveLength(32)
  })

  it('is different for every server', async () => {
    const a = (await startServer()).token
    const b = (await startServer()).token
    expect(a).not.toBe(b)
  })

  it('is a stable length across restarts, so a persisted token round-trips', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pano-control-'))
    dirs.push(dir)
    process.env.PANO_CONTROL_PORT = String(portCounter++)
    const first = new ControlServer(dir)
    const second = new ControlServer(dir)
    // Either the token round-tripped through the OS keystore, or the platform has
    // no keystore and it is session-only. Both are acceptable; a *different*
    // length would not be.
    expect(second.bearerToken).toHaveLength(first.bearerToken.length)
  })
})

describe('authentication', () => {
  it('accepts a correct bearer token', async () => {
    const { port, token } = await startServer(async () => ({ pong: true }))
    const res = await fetch(url(port, '/ping'), { headers: { Authorization: `Bearer ${token}` } })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ pong: true })
  })

  it('rejects a missing token with 401 and a challenge', async () => {
    const { port } = await startServer()
    const res = await fetch(url(port, '/ping'))
    expect(res.status).toBe(401)
    expect(res.headers.get('www-authenticate')).toContain('Bearer')
    expect(await res.json()).toEqual({ error: 'unauthorized' })
  })

  const BAD_HEADERS: [string, string][] = [
    ['a wrong token', `Bearer ${'x'.repeat(43)}`],
    ['an empty bearer value', 'Bearer '],
    ['no scheme', 'justatokenwithoutascheme'],
    ['the wrong scheme', 'Basic dXNlcjpwYXNz'],
    ['an empty header', ''],
    ['a token of the right length but wrong content', `Bearer ${'A'.repeat(43)}`]
  ]
  for (const [name, header] of BAD_HEADERS) {
    it(`rejects ${name}`, async () => {
      const { port, token } = await startServer()
      const value = header.includes('A'.repeat(43)) ? `Bearer ${'B'.repeat(43)}` : header
      void token
      const res = await fetch(url(port, '/ping'), { headers: { Authorization: value } })
      expect(res.status).toBe(401)
    })
  }

  it('is case-insensitive about the scheme, as the scheme is by definition', async () => {
    const { port, token } = await startServer()
    const res = await fetch(url(port, '/ping'), {
      headers: { Authorization: `bearer ${token}` }
    })
    expect(res.status).toBe(200)
  })
})

describe('origin checking', () => {
  const REJECTED_ORIGINS = [
    'https://evil.example',
    'http://192.168.1.5',
    'https://pano.iqtp.top',
    'null',
    'file://',
    'http://127.0.0.1.evil.example'
  ]
  for (const origin of REJECTED_ORIGINS) {
    it(`rejects origin ${origin} with 403`, async () => {
      const { port, token } = await startServer()
      const res = await fetch(url(port, '/ping'), {
        headers: { Authorization: `Bearer ${token}`, Origin: origin }
      })
      expect(res.status).toBe(403)
      expect(await res.json()).toEqual({ error: 'origin not allowed' })
    })
  }

  const ALLOWED_ORIGINS = ['http://127.0.0.1:9999', 'http://localhost:1234', 'https://localhost']
  for (const origin of ALLOWED_ORIGINS) {
    it(`allows loopback origin ${origin}`, async () => {
      const { port, token } = await startServer()
      const res = await fetch(url(port, '/ping'), {
        headers: { Authorization: `Bearer ${token}`, Origin: origin }
      })
      expect(res.status).toBe(200)
    })
  }

  it('checks the origin before auth, so a CSRF attempt cannot probe for the token', async () => {
    const { port } = await startServer()
    // No token, bad origin: the origin failure is what surfaces, so the response
    // must not also advertise that a token is expected.
    const res = await fetch(url(port, '/ping'), { headers: { Origin: 'https://evil.example' } })
    expect(res.status).toBe(403)
    expect(res.headers.get('www-authenticate')).toBeNull()
  })
})

describe('routing', () => {
  it('returns 404 for an unknown path', async () => {
    const { port, token } = await startServer()
    const res = await fetch(url(port, '/nope'), { headers: { Authorization: `Bearer ${token}` } })
    expect(res.status).toBe(404)
  })

  it('passes the query string and body to the handler', async () => {
    let seen: { query: string | null; body: unknown } | null = null
    const { port, token } = await startServer(async (req) => {
      seen = { query: req.query.get('a'), body: req.body }
      return { ok: true }
    })
    const res = await fetch(url(port, '/ping?a=hello'), {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ x: 1 })
    })
    expect(res.status).toBe(200)
    expect(seen).toEqual({ query: 'hello', body: { x: 1 } })
  })

  it('treats a handler returning null as not-found', async () => {
    const { port, token } = await startServer(async () => null)
    const res = await fetch(url(port, '/ping'), { headers: { Authorization: `Bearer ${token}` } })
    expect(res.status).toBe(404)
  })

  it('rejects an unparseable JSON body with 400', async () => {
    const { port, token } = await startServer()
    const res = await fetch(url(port, '/ping'), {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: '{not json'
    })
    expect(res.status).toBe(400)
  })
})

describe('response shape', () => {
  it('always carries a body matching Content-Length', async () => {
    const { port, token } = await startServer(async () => ({ workspaces: [1, 2, 3] }))
    const res = await fetch(url(port, '/ping'), { headers: { Authorization: `Bearer ${token}` } })
    const text = await res.text()
    const declared = Number(res.headers.get('content-length'))
    // The original bug: `end(head)` then `write(body)` started closing the socket
    // before the body went out, so every response arrived truncated.
    expect(Buffer.byteLength(text)).toBe(declared)
    expect(JSON.parse(text)).toEqual({ workspaces: [1, 2, 3] })
  })

  it('sets the no-store and close headers', async () => {
    const { port, token } = await startServer()
    const res = await fetch(url(port, '/ping'), { headers: { Authorization: `Bearer ${token}` } })
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('connection')).toBe('close')
    expect(res.headers.get('content-type')).toContain('application/json')
  })
})

describe('malformed requests', () => {
  it('rejects a request line with no path', async () => {
    const { port } = await startServer()
    expect((await raw(port, 'GET\r\n\r\n')).status).toBe(400)
  })

  it('rejects a header line with no colon', async () => {
    const { port } = await startServer()
    expect((await raw(port, 'GET /ping HTTP/1.1\r\nBrokenHeader\r\n\r\n')).status).toBe(400)
  })

  it('rejects an empty header name', async () => {
    const { port } = await startServer()
    expect((await raw(port, 'GET /ping HTTP/1.1\r\n: value\r\n\r\n')).status).toBe(400)
  })

  it('rejects a request line with four parts', async () => {
    const { port } = await startServer()
    expect((await raw(port, 'GET /ping HTTP/1.1 extra\r\n\r\n')).status).toBe(400)
  })

  it('rejects an over-long header block', async () => {
    const { port } = await startServer()
    const res = await raw(port, `GET /ping HTTP/1.1\r\nX-Big: ${'X'.repeat(40_000)}\r\n\r\n`)
    expect(res.status).toBe(400)
  })

  it('rejects an over-large Content-Length before reading the body', async () => {
    const { port } = await startServer()
    const res = await raw(port, 'POST /ping HTTP/1.1\r\nContent-Length: 5000000\r\n\r\n')
    expect(res.status).toBe(400)
  })

  it('rejects a non-numeric Content-Length', async () => {
    const { port } = await startServer()
    const res = await raw(port, 'POST /ping HTTP/1.1\r\nContent-Length: abc\r\n\r\n')
    expect(res.status).toBe(400)
  })

  it('rejects a truncated body', async () => {
    const { port } = await startServer()
    // Half-close rather than just abandoning the socket: a client that hangs up
    // cannot be answered, and the server is right to simply let go.
    const res = await new Promise<{ status: number | null; text: string }>((resolve) => {
      const socket = net.connect(port, '127.0.0.1', () =>
        socket.end('POST /ping HTTP/1.1\r\nContent-Length: 100\r\n\r\nshort')
      )
      let text = ''
      socket.setEncoding('utf8')
      socket.on('data', (chunk: string) => {
        text += chunk
      })
      socket.on('close', () => {
        const match = /^HTTP\/1\.1 (\d{3})/.exec(text)
        resolve({ status: match ? Number(match[1]) : null, text })
      })
      socket.on('error', () => resolve({ status: null, text }))
      setTimeout(() => {
        socket.destroy()
        resolve({ status: null, text })
      }, 2000)
    })
    expect(res.status).toBe(400)
  })

  it('always answers with JSON and closes the connection', async () => {
    const { port } = await startServer()
    const res = await raw(port, 'GARBAGE\r\n\r\n')
    expect(res.text).toContain('Content-Type: application/json')
    expect(res.text).toContain('Connection: close')
    expect(res.text).toContain('Cache-Control: no-store')
  })
})

describe('port selection', () => {
  it('falls back to the next port when the preferred one is taken', async () => {
    process.env.PANO_CONTROL_PORT = String(portCounter++)
    const preferred = controlPort()
    const first = new ControlServer(mkdtempSync(join(tmpdir(), 'pano-control-')))
    expect(await first.start()).toBe(true)

    const second = new ControlServer(mkdtempSync(join(tmpdir(), 'pano-control-')))
    servers.push(first, second)
    // Same preferred port, so the second must move rather than lose the API.
    expect(await second.start()).toBe(true)
    expect(second.port).toBeGreaterThan(preferred)
    expect(second.status().running).toBe(true)
    expect(second.status().baseUrl).toBe(`http://127.0.0.1:${second.port}`)
  })

  it('reports its base URL', async () => {
    const { server, port } = await startServer()
    expect(server.status().baseUrl).toBe(`http://127.0.0.1:${port}`)
    expect(server.status().running).toBe(true)
  })
})