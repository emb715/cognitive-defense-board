import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { boxOf, overlaps } from '../src/geometry.ts'
import { layoutPlan, normalizePlan } from '../src/layout.ts'
import { extractJson, type ModelRunner } from '../src/model.ts'
import { boardFromPlan, planFromText } from '../src/plan.ts'
import type { PlanSpec } from '../src/types.ts'
import { freshStore } from './helpers.ts'

const plan = (layout: PlanSpec['layout'], sections = 5): PlanSpec => ({
  name: 'Launch',
  layout,
  title: 'Ship the beta',
  center: 'Beta launch',
  sections: Array.from({ length: sections }, (_, s) => ({
    title: `Step ${s + 1}`,
    notes: Array.from({ length: (s % 3) + 2 }, (_, n) => ({ text: `note ${s}.${n}`, action: n === 0 }))
  }))
})

describe('layouts', () => {
  for (const layout of ['route', 'columns', 'map'] as const) {
    test(`${layout}: no two sections overlap and every note sits inside its group`, () => {
      const items = layoutPlan(plan(layout, 7))
      const groups = items.filter(i => i.kind === 'group')
      assert.equal(groups.length, 7)
      for (const a of groups) for (const b of groups) if (a !== b) assert.ok(!overlaps(boxOf(a)!, boxOf(b)!), `${layout}: groups overlap`)
      for (const item of items) {
        if ((item.kind !== 'note' && item.kind !== 'action') || !item.group) continue
        const group = groups.find(g => g.id === item.group)!
        const g = boxOf(group)!
        assert.ok(item.x >= g.x && item.y >= g.y && item.x + item.w <= g.x + g.w && item.y + item.h <= g.y + g.h, `${layout}: note outside its group`)
      }
    })
  }

  test('route numbers its stops and joins them in order', () => {
    const items = layoutPlan(plan('route', 6))
    const groups = items.filter(i => i.kind === 'group')
    assert.deepEqual(groups.map(g => g.kind === 'group' && g.step), [1, 2, 3, 4, 5, 6])
    const arrows = items.filter(i => i.kind === 'arrow')
    assert.equal(arrows.length, 5)
    arrows.forEach((arrow, i) => assert.ok(arrow.kind === 'arrow' && arrow.from === groups[i]!.id && arrow.to === groups[i + 1]!.id))
  })

  test('map joins the centre to every section', () => {
    const items = layoutPlan(plan('map', 4))
    assert.equal(items.filter(i => i.kind === 'arrow').length, 4)
  })

  test('action items become action items', () => {
    const items = layoutPlan(plan('columns', 2))
    assert.equal(items.filter(i => i.kind === 'action').length, 2)
  })

  test('a laid-out plan is a valid board', () => {
    const { store } = freshStore()
    const board = boardFromPlan(store, plan('route'))
    assert.ok(board.items.length > 10)
    assert.equal(board.layout, 'route')
  })
})

describe('plan normalisation', () => {
  test('trims, defaults and drops empties', () => {
    const spec = normalizePlan({ layout: 'spiral', sections: [{ title: ' A ', notes: ['one', { text: '' }, { text: 'two', action: true, color: 'blue' }] }, { title: '', notes: [] }] })
    assert.equal(spec.layout, 'route')
    assert.equal(spec.name, 'New plan')
    assert.equal(spec.sections.length, 1)
    assert.deepEqual(spec.sections[0]!.notes.map(n => n.text), ['one', 'two'])
  })

  test('refuses a plan with nothing in it', () => {
    assert.throws(() => normalizePlan({ sections: [] }))
    assert.throws(() => normalizePlan('nope'))
  })
})

describe('plan from text', () => {
  test('parses a fenced reply and keeps the layout the person chose', async () => {
    const calls: string[] = []
    const runner: ModelRunner = {
      async complete(request) {
        calls.push(request.prompt)
        assert.equal(request.role, 'planning')
        return 'Here you go:\n```json\n' + JSON.stringify(plan('map', 3)) + '\n```'
      }
    }
    const spec = await planFromText(runner, 'launch the beta in three steps', 'columns')
    assert.equal(spec.layout, 'columns')
    assert.equal(spec.sections.length, 3)
    assert.match(calls[0]!, /<<<PLAN\nlaunch the beta/)
  })

  test('a reply with no JSON is an error, not an empty board', async () => {
    const runner: ModelRunner = { complete: async () => 'Sorry, I cannot.' }
    await assert.rejects(planFromText(runner, 'x'), /no JSON/)
    assert.throws(() => extractJson('{"broken": '), /JSON/)
  })
})
