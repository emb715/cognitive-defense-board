import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { checkReply } from '../src/model.ts'
import { extractJson } from '../src/model-io.ts'

describe('model replies that are really errors', () => {
  test('an expired sign-in says so, with how to fix it', () => {
    assert.throws(() => checkReply('Failed to authenticate: OAuth session expired and could not be refreshed'), /Claude sign-in failed: .*OAuth session expired.*\/login/)
  })

  test('a refused call says the service refused it', () => {
    assert.throws(() => checkReply('API Error: 529 overloaded'), /The model service refused the call/)
  })

  test('real answers pass through untouched, even short ones', () => {
    assert.equal(checkReply('{"summary":"ok"}'), '{"summary":"ok"}')
    assert.equal(checkReply('Here is the board you asked for.'), 'Here is the board you asked for.')
  })

  test('a reply with no JSON shows how it began', () => {
    assert.throws(() => extractJson('Sorry, I cannot help with that.'), /no JSON object \(it began: "Sorry, I cannot help with that\."\)/)
  })
})
