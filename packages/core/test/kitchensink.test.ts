import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { CommentStore } from '../src/comments.ts'
import { HEAT_TITLE, IMPACT_TITLE, OPTIONS_TITLE, RISK_TITLE, TIMELINE_TITLE, DATA_MODEL_TITLE } from '../src/diagrams.ts'
import { KITCHEN_SINK, kitchenSink } from '../src/demo.ts'
import { EvidenceStore } from '../src/evidence/store.ts'
import { freshStore } from './helpers.ts'

describe('the kitchen sink', () => {
  test('one board with every component, cited, made without a model call, and made again in place', async () => {
    const { store } = freshStore()
    const first = await kitchenSink(store)
    const { board } = await kitchenSink(store)
    const evidence = new EvidenceStore(store.db)
    assert.equal(evidence.listChanges().filter(c => c.name === KITCHEN_SINK).length, 1, 'running it again replaces the old one')
    assert.equal(store.findBoard(first.board), null)

    const b = store.getBoard(board)
    const cards = b.items.filter(i => i.kind === 'card')
    const titles = new Set(cards.map(c => c.kind === 'card' && c.title))
    for (const t of ['How it works', 'System context', 'Threat model', 'Glossary', HEAT_TITLE, IMPACT_TITLE, OPTIONS_TITLE, RISK_TITLE, TIMELINE_TITLE, DATA_MODEL_TITLE]) assert.ok(titles.has(t), t)
    const roles = new Set(cards.map(c => c.kind === 'card' && c.role))
    for (const r of ['summary', 'sequence', 'lifecycle', 'requirement', 'decision', 'data', 'boundary', 'failure', 'invariant', 'risk', 'loose_end', 'follow_up', 'plan', 'impact', 'area', 'diff', 'timeline']) assert.ok(roles.has(r as never), r)
    for (const k of ['note', 'action', 'text', 'arrow', 'stroke', 'group']) assert.ok(b.items.some(i => i.kind === k), k)

    const seq = cards.find(c => c.kind === 'card' && c.role === 'sequence')!
    assert.ok(seq.kind === 'card' && /refunds\.ts:\d+\)/.test(seq.body), 'steps anchored to real lines')
    assert.ok(b.items.some(i => i.kind === 'arrow' && i.label?.startsWith('uses')), 'a real import edge between changed areas')
    assert.equal(cards.filter(c => c.kind === 'card' && c.by === 'claude' && !c.evidence?.length).length, 0, 'nothing inferred')
    assert.equal(new CommentStore(store.db).threads({ board }).length, 1, 'a comment thread')
    assert.equal(store.proposals(board).length, 1, 'a suggestion to review')
  })
})
