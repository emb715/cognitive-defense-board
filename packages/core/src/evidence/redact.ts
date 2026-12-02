/**
 * Strip secrets and tokens from text before it is stored or shown.
 *
 * The store runs every record through `redactRecord`, so no adapter can skip it. Patterns cover
 * known credential shapes; a last pass catches long high-entropy strings that sit next to a word
 * like "token" or "key". Git SHAs, UUIDs and hashes in plain hex are left alone: they are evidence.
 */

export type RedactionHit = { kind: string }

const MASK = (kind: string) => `[redacted:${kind}]`

type Rule = { kind: string; pattern: RegExp; replace?: (match: string, ...groups: string[]) => string }

const RULES: Rule[] = [
  // Private key blocks, whole.
  { kind: 'private-key', pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g },
  { kind: 'anthropic-key', pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { kind: 'openai-key', pattern: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}/g },
  { kind: 'github-token', pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/g },
  { kind: 'gitlab-token', pattern: /\bglpat-[A-Za-z0-9_-]{20,}/g },
  { kind: 'slack-token', pattern: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g },
  { kind: 'slack-webhook', pattern: /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/]+/g },
  { kind: 'stripe-key', pattern: /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}/g },
  { kind: 'aws-access-key', pattern: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g },
  { kind: 'google-key', pattern: /\bAIza[A-Za-z0-9_-]{35}\b/g },
  { kind: 'npm-token', pattern: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { kind: 'jwt', pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  // user:password@ in URLs keeps the host, drops the secret.
  { kind: 'url-credentials', pattern: /\b([a-z][a-z0-9+.-]*:\/\/)([^\s:/@]+):([^\s/@]+)@/gi, replace: (_m, scheme: string, user: string) => `${scheme}${user}:${MASK('password')}@` },
  // Authorization headers.
  { kind: 'auth-header', pattern: /\b(authorization\s*[:=]\s*["']?(?:bearer|basic|token)\s+)([A-Za-z0-9._~+/=-]{8,})/gi, replace: (_m, head: string) => `${head}${MASK('auth-header')}` },
  // KEY=value and "key": "value" where the name says secret. Keeps the name, drops the value.
  {
    kind: 'assignment',
    pattern: /\b([A-Za-z0-9_.-]*(?:password|passwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|auth)[A-Za-z0-9_.-]*["']?\s*[:=]\s*["']?)([^\s"',;}{)]{6,})/gi,
    replace: (match: string, head: string, value: string) => (looksLikeEvidence(value) || looksLikeCode(value) ? match : `${head}${MASK('secret')}`)
  }
]

const TYPE_WORDS = /^(?:string|number|boolean|bigint|object|unknown|any|never|void|str|int|bool|bytes|optional|required|none|nil|null|undefined|true|false)$/i

/** `tokenCount = countTokens(text)`, `password: string`, `token: process.env.X`: code, not a secret value. */
function looksLikeCode(value: string): boolean {
  if (/^\[redacted/.test(value) || /^(?:process\.env|env\.|os\.environ|\$\{|\$[A-Z_]+|<)/.test(value)) return true
  if (value.includes('(') || TYPE_WORDS.test(value)) return true
  // A plain identifier with no digits: camelCase, PascalCase or snake_case names are code.
  return /^[A-Za-z_$][A-Za-z_$]*$/.test(value) && (/[a-z][A-Z]/.test(value) || /_/.test(value) || value.length <= 12)
}

/** Hex hashes (git SHAs, digests) and UUIDs are references, not secrets. */
function looksLikeEvidence(value: string): boolean {
  return /^[0-9a-f]{7,64}$/i.test(value) || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
}

function entropy(value: string): number {
  const counts = new Map<string, number>()
  for (const ch of value) counts.set(ch, (counts.get(ch) ?? 0) + 1)
  let bits = 0
  for (const n of counts.values()) {
    const p = n / value.length
    bits -= p * Math.log2(p)
  }
  return bits
}

const NEAR_SECRET_WORD = /(?:token|secret|key|password|credential|bearer|auth)/i

/** Long random-looking strings close to a secret-ish word. */
function entropyPass(text: string, hits: RedactionHit[]): string {
  return text.replace(/[A-Za-z0-9_+/=-]{32,}/g, (candidate, offset: number) => {
    if (looksLikeEvidence(candidate) || candidate.startsWith('[redacted')) return candidate
    const classes = [/[a-z]/, /[A-Z]/, /[0-9]/].filter(r => r.test(candidate)).length
    if (classes < 3 || entropy(candidate) < 4.2) return candidate
    const before = text.slice(Math.max(0, offset - 40), offset)
    if (!NEAR_SECRET_WORD.test(before)) return candidate
    hits.push({ kind: 'high-entropy' })
    return MASK('high-entropy')
  })
}

export function redact(text: string): { text: string; hits: RedactionHit[] } {
  if (!text) return { text, hits: [] }
  const hits: RedactionHit[] = []
  let out = text
  for (const rule of RULES) {
    out = out.replace(rule.pattern, (...args: unknown[]) => {
      const match = args[0] as string
      const groups = args.slice(1, -2) as string[]
      const next = rule.replace ? rule.replace(match, ...groups) : MASK(rule.kind)
      if (next !== match) hits.push({ kind: rule.kind })
      return next
    })
  }
  out = entropyPass(out, hits)
  return { text: out, hits }
}

/** Redact every string inside a JSON-like value. */
export function redactDeep<T>(value: T, hits: RedactionHit[] = []): T {
  if (typeof value === 'string') {
    const result = redact(value)
    hits.push(...result.hits)
    return result.text as T
  }
  if (Array.isArray(value)) return value.map(v => redactDeep(v, hits)) as T
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactDeep(v, hits)])) as T
  }
  return value
}
