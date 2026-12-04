import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { answerKey } from '../src/defense/answers.ts'
import { toBriefHtml, toBriefMarkdown } from '../src/defense/brief.ts'
import { DefenseStore } from '../src/defense/defense.ts'
import { diffCardBody, diffsOf, splitHunks } from '../src/defense/diffs.ts'
import { EvidenceStore } from '../src/evidence/store.ts'
import type { EvidenceRecord } from '../src/evidence/types.ts'
import { freshStore } from './helpers.ts'

const PATCH = ['@@ -10,4 +10,5 @@ fn tick()', ' let now = clock();', '-if now > end {', '-    stop();', '+if now >= end {', '+    stop(now);', '+    log("ended");', ' }', '@@ -40,2 +41,2 @@', '-old();', '+new();'].join('\n')

const file = (path: string, status: string, add: number, del: number, text = PATCH, at = 1): EvidenceRecord => ({
  id: `git:file:s1:${path}`,
  source: 'git',
  kind: 'file_change',
  at,
  ref: { kind: 'commit', repo: '/r', sha: 's1', path },
  title: `${status} ${path}`,
  text,
  meta: { sha: 's1', path, status, additions: add, deletions: del }
})

describe('before and after from the real diff', () => {
  test('a hunk splits into rows: context on both sides, removals beside additions, line numbers kept', () => {
    const { hunks, more } = splitHunks(PATCH)
    assert.equal(more, 0)
    assert.equal(hunks.length, 2)
    const rows = hunks[0]!.rows
    assert.deepEqual(rows[0], { old: { n: 10, text: 'let now = clock();', changed: false }, new: { n: 10, text: 'let now = clock();', changed: false } })
    assert.deepEqual([rows[1]!.old?.text, rows[1]!.new?.text], ['if now > end {', 'if now >= end {'])
    assert.deepEqual([rows[3]!.old, rows[3]!.new?.text, rows[3]!.new?.n], [undefined, '    log("ended");', 13], 'an extra addition has no left side')
    assert.deepEqual([rows[4]!.old?.n, rows[4]!.new?.n], [13, 14], 'numbering carries on after the change')
    assert.equal(hunks[1]!.rows[0]!.old?.n, 40)
  })

  test('long patches are cut, and say so', () => {
    const { hunks, more } = splitHunks(PATCH, 1, 2)
    assert.equal(more, 1)
    assert.equal(hunks[0]!.rows.length, 2)
    assert.ok(hunks[0]!.cut)
  })

  test('picks modified source first, then new files, docs last; never tests or lockfiles', () => {
    const picked = diffsOf([
      file('server/core/src/quest.rs', 'M', 10, 5),
      file('server/core/src/big_new.rs', 'A', 900, 0),
      file('docs/adr/0016.md', 'M', 400, 10),
      file('server/core/tests/quest.rs', 'M', 300, 0),
      file('Cargo.lock', 'M', 500, 500),
      file('server/host/src/server.rs', 'M', 40, 2),
      { ...file('client/art.png', 'M', 0, 0), text: 'Binary file changed' }
    ])
    assert.deepEqual(picked.map(d => d.path), ['server/host/src/server.rs', 'server/core/src/quest.rs', 'server/core/src/big_new.rs', 'docs/adr/0016.md'])
    assert.equal(picked[0]!.record, 'git:file:s1:server/host/src/server.rs')
  })

  test('the brief draws them side by side, escaped and cited, and the Markdown keeps a fence the code cannot close', () => {
    const { store } = freshStore()
    const evidence = new EvidenceStore(store.db)
    const change = evidence.createChange('Ticks', { repo: '/r', since: '2026-01-01' })
    const tricky = ['@@ -1,1 +1,1 @@', '-<script>alert(1)</script>', '+const s = "```";'].join('\n')
    evidence.saveCollected(change.id, [{ records: [file('server/core/src/tick.rs', 'M', 1, 1, tricky)], links: [], warnings: [] }])
    const board = store.createBoard({ name: 'What happened' }, [{ id: 's', kind: 'card', by: 'claude', role: 'summary', title: 'In short', body: 'x', x: 0, y: 0, w: 10, h: 10 }])
    evidence.updateChange(change.id, { board: board.id })
    const key = answerKey(evidence, new DefenseStore(store.db), evidence.change(change.id), board)
    assert.equal(key.diffs.length, 1)
    assert.equal(key.diffs[0]!.evidence[0]!.id, 'git:file:s1:server/core/src/tick.rs')
    const html = toBriefHtml(key)
    assert.match(html, /<h2>Before and after<\/h2>/)
    assert.match(html, /<th colspan="2">Before<\/th><th colspan="2">After<\/th>/)
    assert.ok(!html.includes('<script>alert'), 'code is escaped')
    assert.match(html, /class="code del">&lt;script&gt;/)
    const md = toBriefMarkdown(key)
    assert.match(md, /^````diff$/m, 'fence longer than the triple backticks in the code')
    assert.match(md, /^\+const s = "```";$/m)
  })

  test('a board card carries the diff as text that reads back the same, cut under the limit', () => {
    const [d] = diffsOf([file('server/core/src/quest.rs', 'M', 3, 2)])
    const body = diffCardBody(d!)
    const [summary, ...patch] = body.split('\n')
    assert.equal(summary, 'modified · +3 −2 · s1')
    assert.deepEqual(splitHunks(patch.join('\n')).hunks, d!.hunks, 'the card reads back to the same rows')
    const tight = diffCardBody(d!, 80)
    assert.ok(tight.length <= 80 + '\n… more in the commit'.length)
    assert.match(tight, /… more in the commit$/)
  })
})
