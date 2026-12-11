import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, test } from 'node:test'
import { dark, light, TOKENS_CSS } from '../src/design/tokens.ts'

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')

describe('design tokens', () => {
  test('light and dark set the same names', () => {
    assert.deepEqual(Object.keys(dark).sort(), Object.keys(light).sort())
  })

  test('the CSS carries every token, with dark values under the dark media query', () => {
    for (const name of Object.keys(light)) assert.match(TOKENS_CSS, new RegExp(`--${name}: `))
    const darkBlock = TOKENS_CSS.slice(TOKENS_CSS.indexOf('prefers-color-scheme: dark'))
    assert.ok(darkBlock.includes(`--accent: ${dark.accent};`))
  })

  // A hex colour in a stylesheet is a colour that ignores light and dark and drifts from the system.
  for (const path of ['packages/web/src/styles.css', 'site/style.css']) {
    test(`${path} takes its colours from the tokens`, () => {
      assert.deepEqual(read(path).match(/#[0-9a-f]{3,8}\b/gi) ?? [], [], 'use a token from packages/core/src/design/tokens.ts')
    })
  }

  test('the exported board and the brief use the shared tokens', () => {
    for (const path of ['packages/core/src/export.ts', 'packages/core/src/defense/brief.ts']) {
      const source = read(path)
      assert.match(source, /\$\{TOKENS_CSS\}/)
      assert.doesNotMatch(source, /#[0-9a-f]{6}\b/i, path)
    }
  })
})
