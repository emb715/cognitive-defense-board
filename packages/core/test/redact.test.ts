import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { redact, redactDeep } from '../src/evidence/redact.ts'

// Built from parts so this file never holds a credential-shaped literal a scanner would flag.
const fake = {
  anthropic: 'sk-' + 'ant-api03-' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6',
  github: 'gh' + 'p_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8',
  aws: 'AK' + 'IA' + 'ABCDEFGHIJKLMNOP',
  slack: 'xo' + 'xb-' + '1234567890-abcdefghij',
  jwt: 'ey' + 'JhbGciOiJIUzI1NiJ9.ey' + 'JzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
  pem: '-----BEGIN ' + 'RSA PRIVATE KEY-----\nMIIEow...\n-----END RSA PRIVATE KEY-----'
}

describe('redaction', () => {
  for (const [name, secret] of Object.entries(fake)) {
    test(`strips a ${name} credential`, () => {
      const { text, hits } = redact(`before ${secret} after`)
      assert.ok(!text.includes(secret), text)
      assert.match(text, /^before \[redacted:[a-z-]+\]/)
      assert.ok(hits.length >= 1)
    })
  }

  test('keeps the name of an env assignment and drops its value', () => {
    const { text } = redact('DATABASE_PASSWORD=hunter2hunter2\napi_key: "q8Zr2LmP0wXy"')
    assert.match(text, /DATABASE_PASSWORD=\[redacted:secret\]/)
    assert.match(text, /api_key: "\[redacted:secret\]"/)
  })

  test('keeps credentials out of URLs but keeps the host', () => {
    const { text } = redact('postgres://ao:s3cretpass@db.internal:5432/ao')
    assert.equal(text, 'postgres://ao:[redacted:password]@db.internal:5432/ao')
  })

  test('strips bearer tokens in headers', () => {
    const { text } = redact('curl -H "Authorization: Bearer abcdefghijklmnop123456"')
    assert.ok(!text.includes('abcdefghijklmnop123456'))
  })

  test('leaves evidence alone: SHAs, UUIDs, ordinary code', () => {
    const plain = [
      'commit 385967a1b2c3d4e5f60718293a4b5c6d7e8f9012 fixed it',
      'session 13a68e79-f3b0-4254-af31-2f01a72cdd34',
      'const tokenCount = countTokens(text)',
      'token: process.env.GITHUB_TOKEN',
      'password: string // a field in the login form'
    ].join('\n')
    assert.equal(redact(plain).text, plain)
  })

  test('catches a high-entropy string next to a secret word', () => {
    const value = 'Zq8Xv2Lm9Pw4Ry7Tn3Ks6Hb1Jd5Gf0Ac8Ue2Wo'
    assert.ok(!redact(`the session token is ${value}`).text.includes(value))
    assert.ok(redact(`the build artifact is ${value}`).text.includes(value), 'not next to a secret word')
  })

  test('redacts every string in nested values', () => {
    const hits: { kind: string }[] = []
    const out = redactDeep({ a: [`x ${fake.github}`], b: { c: fake.aws }, n: 3 }, hits)
    assert.ok(!JSON.stringify(out).includes(fake.github))
    assert.equal(out.n, 3)
    assert.equal(hits.length, 2)
  })
})
