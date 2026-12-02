import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { EvidenceRecord } from '../src/evidence/types.ts'
import type { ModelRunner } from '../src/model-io.ts'
import { synthesizeInPasses } from '../src/whathappened/findings.ts'
import { buildPack, slicePacks } from '../src/whathappened/pack.ts'

/** n commits, each with a body long enough to overflow a small budget. */
function commits(n: number): EvidenceRecord[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `git:commit:c${i}`,
    source: 'git',
    kind: 'commit',
    at: 1_000 + i,
    ref: { kind: 'commit', repo: '/r', sha: `c${i}` },
    title: `commit number ${i}`,
    text: `why ${i}: `.padEnd(300, 'x'),
    meta: { sha: `c${i}`, short: `c${i}` }
  }))
}

describe('slicing a long change', () => {
  test('every record lands in exactly one slice, in time order, each within the budget, all sharing one set of handles', () => {
    const records = commits(40)
    assert.ok(buildPack(records, 3_000).omitted > 0, 'one pack would leave evidence out')
    const slices = slicePacks(records, 3_000, 10)
    assert.ok(slices.length > 1)
    for (const s of slices) assert.ok(s.text.length <= 3_000, 'within budget')
    const seen = slices.flatMap(s => [...s.text.matchAll(/^\[(E\d+)\]/gm)].map(m => m[1]!))
    assert.equal(seen.length, 40)
    assert.equal(new Set(seen).size, 40, 'no record twice')
    assert.deepEqual(seen, [...seen].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))), 'time order across slices')
    assert.ok(slices.every(s => s.handles === slices[0]!.handles))
    assert.equal(slices[0]!.omitted, 0)
  })

  test('a change bigger than every slice together drops its lowest-value records and says how many', () => {
    const slices = slicePacks(commits(200), 3_000, 2)
    assert.ok(slices.length <= 3)
    assert.ok(slices[0]!.omitted > 0)
  })
})

describe('explaining in passes', () => {
  const runner = (calls: string[], running = { now: 0, max: 0 }): ModelRunner => ({
    async complete(request) {
      calls.push(request.prompt)
      running.now++
      running.max = Math.max(running.max, running.now)
      await new Promise(r => setTimeout(r, 5))
      running.now--
      const slice = /Slice (\d+) of/.exec(request.prompt)
      if (slice && !request.prompt.includes('<<<NOTES')) {
        const first = /^\[(E\d+)\]/m.exec(request.prompt)![1]
        return JSON.stringify({ summary: `slice ${slice[1]}`, summary_evidence: [first], decisions: [{ title: `d${slice[1]}`, decided: 'x', alternatives: [], why: 'y', tradeoffs: [], owner: 'person', serves: [], evidence: [first] }] })
      }
      return JSON.stringify({ summary: 'merged', summary_evidence: ['E1', 'E40', 'E999'] })
    }
  })

  test('a change that fits takes one call', async () => {
    const calls: string[] = []
    const out = await synthesizeInPasses(runner(calls), commits(3), [], 'Small')
    assert.equal(calls.length, 1)
    assert.equal(out.passes, 1)
  })

  test('a long change: one call per slice, at most 3 at once, then one merge that sees every slice\'s notes', async () => {
    const calls: string[] = []
    const running = { now: 0, max: 0 }
    const progress: string[] = []
    const out = await synthesizeInPasses(runner(calls, running), commits(40), [], 'Long', { budget: 3_000, maxSlices: 10, onProgress: t => progress.push(t) })
    const slices = slicePacks(commits(40), 3_000, 10).length
    assert.equal(calls.length, slices + 1)
    assert.equal(out.passes, slices + 1)
    assert.ok(running.max <= 3, 'never more than 3 calls at once')
    const merge = calls.at(-1)!
    for (let i = 1; i <= slices; i++) assert.match(merge, new RegExp(`## Slice ${i} of ${slices}`))
    assert.match(merge, /"summary":"slice 1"/)
    assert.equal(out.summary, 'merged')
    assert.deepEqual(out.summaryEvidence, ['git:commit:c0', 'git:commit:c39'], 'handles resolve across the whole change; unknown ones are dropped')
    assert.match(progress[0]!, /reading it in \d+ slices/)
    assert.equal(progress.at(-1), 'Merging the notes into one explanation')
  })

  test('stopping between slices stops the passes', async () => {
    const stop = new AbortController()
    stop.abort()
    await assert.rejects(synthesizeInPasses(runner([]), commits(40), [], 'Long', { budget: 3_000, signal: stop.signal }), /Stopped/)
  })
})
