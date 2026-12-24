/**
 * Secret redaction.
 *
 * Applied to every log line as it is written, and again to a diagnostics report
 * before it touches disk. Two separate reasons, and the second is why it is not
 * just a report-time concern:
 *
 *  - a log file sits in `%APPDATA%` in plaintext and is swept up by whatever the
 *    user does with "send me your logs", support tooling, or a bug report;
 *  - the app logs HTTP details, and an Authorization header or an API key in a
 *    query string is exactly the kind of thing that gets pasted into an issue
 *    tracker.
 *
 * Redacting at the single write choke point means no call site can forget, and a
 * future `Log.info(\`key=${key}\`)` is safe by default rather than by discipline.
 *
 * ## What this cannot do
 *
 * Patterns match shape, not identity. A secret in a shape nobody anticipated is
 * not caught, which is why the log level floor and the retention window matter
 * as much as this file does. Everything here is a best-effort net, not a
 * guarantee — and the replacements are deliberately uniform (`[redacted]`) so a
 * reader cannot infer length or first characters from them.
 */

/**
 * One named pattern, kept as a list so the diagnostics report can name what it
 * removed.
 *
 * `prefixGroup` / `suffixGroup` name the capture groups to *keep*. Every other
 * group is part of the secret and is dropped. They are explicit rather than
 * inferred from the group count because the two `keepPrefix` rules have
 * different shapes: `key-value` ends at the value, while `url-credentials` has a
 * trailing `@` worth preserving so the URL still reads.
 */
interface Rule {
  readonly name: string
  readonly test: RegExp
  /** Group to keep before the secret, if the secret is only part of the match. */
  readonly prefixGroup?: number
  /** Group to keep after the secret, if there is trailing punctuation. */
  readonly suffixGroup?: number
}

const RULES: Rule[] = [
  // `api_key=...`, `"token": "..."`, `password=...`, and the common capitalised
  // spellings. The quoted-value form is matched first inside the alternation so
  // the closing quote survives.
  {
    name: 'key-value',
    test: /(\b(?:api[_-]?key|apikey|xi-api-key|x-goog-api-key|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|secret|password|passwd|pwd|cookie)\b"?\s*[:=]\s*"?)([^\s",;}]+)/gi,
    prefixGroup: 1
  },
  // Query-string `?key=...` / `&key=...` (e.g. Google Live WebSocket / REST URLs).
  { name: 'query-key', test: /([?&]key=)[^&#\s"'<>]+/gi, prefixGroup: 1 },
  // `Authorization: Bearer <token>` — the header form.
  { name: 'bearer', test: /\b(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi, prefixGroup: 1 },
  // JWTs, wherever they appear.
  { name: 'jwt', test: /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*/g },
  // Provider keys with recognisable prefixes (OpenAI/OpenRouter sk-, ElevenLabs sk_, Groq gsk_).
  { name: 'sk-key', test: /\b(?:sk-|sk_|gsk_)[A-Za-z0-9_-]{8,}/g },
  // GitHub tokens: ghp_, gho_, ghu_, ghs_, ghr_, github_pat_.
  { name: 'github-token', test: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b/g },
  { name: 'github-pat', test: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  // AWS access key ids.
  { name: 'aws-key', test: /\bAKIA[0-9A-Z]{16}\b/g },
  // Google API keys.
  { name: 'google-key', test: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  // Slack tokens and webhooks.
  { name: 'slack-token', test: /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g },
  // Credentials embedded in a URL: `https://user:pass@host`.
  {
    name: 'url-credentials',
    test: /(\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:)[^\s/@]+(@)/gi,
    prefixGroup: 1,
    suffixGroup: 2
  },
  // The control API's own bearer token, which is a 64-hex random string. Only
  // matched when labelled, so ordinary hashes in a log are left alone.
  {
    name: 'control-token',
    test: /(\b(?:PANO_CONTROL_TOKEN|control[_-]?token)\b"?\s*[:=]\s*"?)([A-Za-z0-9]{32,})/gi,
    prefixGroup: 1
  }
]

const REPLACEMENT = '[redacted]'

/**
 * Replace anything that looks like a secret in `text`.
 *
 * Idempotent, and safe on multi-line text: the patterns are not anchored to line
 * boundaries except where a key name must precede the value, so a log line's
 * timestamp and level are never touched.
 */
export function redact(text: string): string {
  if (!text) return text
  let out = text
  for (const rule of RULES) {
    /*
     * `lastIndex` is reset explicitly because these are module-level `/g`
     * regexes: a shared one would carry state between calls and silently skip
     * matches on every second string. `String.replace` resets it too, but only
     * for the regex it is given, and the reset belongs here rather than relying
     * on that.
     */
    rule.test.lastIndex = 0
    if (rule.prefixGroup === undefined && rule.suffixGroup === undefined) {
      out = out.replace(rule.test, REPLACEMENT)
      rule.test.lastIndex = 0
      continue
    }
    /*
     * `String.replace` passes `(match, ...captures, offset, input)`, so the two
     * trailing arguments are not capture groups and are dropped before any group
     * arithmetic. Only the groups the rule named are re-emitted; everything else
     * in the match was the secret.
     */
    out = out.replace(rule.test, (_match: string, ...rest: unknown[]) => {
      const captures = rest.slice(0, -2)
      const prefix =
        rule.prefixGroup === undefined ? '' : String(captures[(rule.prefixGroup ?? 1) - 1] ?? '')
      const suffix =
        rule.suffixGroup === undefined ? '' : String(captures[rule.suffixGroup - 1] ?? '')
      return `${prefix}${REPLACEMENT}${suffix}`
    })
    rule.test.lastIndex = 0
  }
  return out
}

/**
 * What `redact` would remove, for the diagnostics report.
 *
 * Lets a report say "3 secret-shaped values were redacted" so the reader knows
 * something was there, without the report carrying them.
 */
export function countSecrets(text: string): number {
  let found = 0
  for (const rule of RULES) {
    rule.test.lastIndex = 0
    const matches = text.match(rule.test)
    if (matches) found += matches.length
  }
  return found
}

export const REDACTION_RULES = RULES.map((r) => r.name)
