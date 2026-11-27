/**
 * Secret redaction.
 *
 * The contract is deliberately narrow: patterns match shape, not identity, and
 * this cannot catch a secret in a shape nobody anticipated. What it must do is
 * catch the shapes that actually occur — the ones a support bundle or a pasted
 * log line would carry — without mangling the rest of the line so badly that the
 * log stops being diagnosable.
 */
import { describe, expect, it } from 'vitest'
import { countSecrets, redact, REDACTION_RULES } from '../src/main/util/redact'

describe('redact', () => {
  it('removes an OpenRouter-style key from a labelled value', () => {
    const out = redact('starting with api_key=sk-or-v1-abcdefghijklmnop')
    expect(out).not.toContain('abcdefghijklmnop')
    expect(out).toContain('[redacted]')
  })

  it('removes a bearer token but keeps the scheme, so the log still reads', () => {
    const out = redact('Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxIn0.dBjftJeZ4CVP')
    expect(out).toContain('Bearer [redacted]')
    expect(out).not.toContain('dBjftJeZ4CVP')
  })

  it('removes a bare JWT wherever it appears', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'
    expect(redact(`response body contained ${jwt}`)).not.toContain('SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV')
  })

  it('removes GitHub and AWS key shapes', () => {
    expect(redact('token ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123')).not.toContain('ABCDEFGHIJKLMNOP')
    expect(redact('key AKIAIOSFODNN7EXAMPLE')).not.toContain('AKIAIOSFODNN7EXAMPLE')
  })

  it('strips credentials from a URL but keeps the host readable', () => {
    const out = redact('fetching https://alice:hunter2@example.com/api failed')
    expect(out).not.toContain('hunter2')
    expect(out).toContain('example.com')
  })

  it('handles JSON-shaped settings without destroying the JSON', () => {
    const out = redact('{"apiKey":"sk-abcdefghijklmn","model":"gpt-4"}')
    expect(out).toContain('[redacted]')
    expect(out).toContain('gpt-4')
  })

  it('leaves ordinary log lines untouched', () => {
    const line = '2026-10-02T09:00:00.000Z [INFO ] Pane thorn started cmd.exe (pid 1234)'
    expect(redact(line)).toBe(line)
  })

  it('does not treat an ordinary word containing "token" as a secret', () => {
    // The rule requires a separator, so prose survives.
    const out = redact('tokenizer warm-up complete')
    expect(out).toBe('tokenizer warm-up complete')
  })

  it('is idempotent, so double-redaction is harmless', () => {
    const once = redact('api_key=sk-abcdefghijklmnop')
    expect(redact(once)).toBe(once)
  })

  it('is safe on empty input', () => {
    expect(redact('')).toBe('')
  })

  it('is safe on multi-line text and does not lose lines', () => {
    const text = 'line one\napi_key=sk-abcdefghijklmnop\nline three'
    const out = redact(text)
    expect(out.split('\n')).toHaveLength(3)
    expect(out).toContain('line one')
    expect(out).toContain('line three')
  })

  it('never leaves a prefix of a secret behind', () => {
    const out = redact('password=correct-horse-battery-staple')
    expect(out).not.toContain('correct-horse')
  })
})

describe('countSecrets', () => {
  it('counts without revealing', () => {
    expect(countSecrets('api_key=sk-abcdefghijklmnop')).toBeGreaterThan(0)
    expect(countSecrets('nothing sensitive here')).toBe(0)
  })
})

describe('the rule list', () => {
  it('is exported so the diagnostics report can name what it removed', () => {
    expect(REDACTION_RULES).toContain('jwt')
    expect(REDACTION_RULES).toContain('url-credentials')
  })
})