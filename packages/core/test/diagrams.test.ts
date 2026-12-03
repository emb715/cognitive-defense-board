import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { areaStats, impactStats, layoutFlow, layoutImpact, layoutSequence, layoutTreemap, parseSequence } from '../src/diagrams.ts'

describe('diagram geometry', () => {
  test('flows that loop still give whole numbers, with no empty column', () => {
    // b and c feed each other, and a skips straight to c: ranks can jump a column.
    const l = layoutFlow({
      parts: ['a', 'b', 'c', 'd'].map(id => ({ id, name: id, does: '' })),
      flows: [{ from: 'a', to: 'c', label: '' }, { from: 'c', to: 'b', label: '' }, { from: 'b', to: 'c', label: '' }, { from: 'd', to: 'd', label: '' }]
    })
    assert.ok(Number.isFinite(l.width) && Number.isFinite(l.height))
    assert.ok(l.nodes.every(n => Number.isFinite(n.x) && Number.isFinite(n.y)))
    const xs = [...new Set(l.nodes.map(n => n.x))].sort((a, b) => a - b)
    assert.equal(l.width, 40 + xs.length * l.box.w + (xs.length - 1) * 110, 'width counts only columns that hold a part')
  })

  test('a sequence card body reads back into steps and lays out one row each', () => {
    const { trigger, steps } = parseSequence('Starts when: tick\n1. Loop → Host: date (server/app/main.rs:241)\n2. Host → Host: dispatch (server/host/admin.rs, line not found)\nnot a step')
    assert.equal(trigger, 'tick')
    assert.deepEqual(steps.map(s => [s.from, s.to, s.path, s.line]), [['Loop', 'Host', 'server/app/main.rs', 241], ['Host', 'Host', 'server/host/admin.rs', undefined]])
    const l = layoutSequence(steps)
    assert.equal(l.actors.length, 2)
    assert.ok(l.steps[1]!.self, 'a step to the same part loops back')
    assert.ok(l.steps[1]!.y > l.steps[0]!.y)
  })

  test('the heat map: tiles fill the space, sized by value, never overlapping; zeros get none', () => {
    const tiles = layoutTreemap([{ id: 'a', value: 600 }, { id: 'b', value: 300 }, { id: 'c', value: 100 }, { id: 'z', value: 0 }], 1000, 300)
    assert.deepEqual(tiles.map(t => t.id), ['a', 'b', 'c'])
    const area = (id: string) => { const t = tiles.find(x => x.id === id)!; return t.w * t.h }
    assert.ok(Math.abs(area('a') / (1000 * 300) - 0.6) < 1e-9 && Math.abs(area('c') / (1000 * 300) - 0.1) < 1e-9, 'area is proportional to value')
    for (const t of tiles) assert.ok(t.x >= -1e-9 && t.y >= -1e-9 && t.x + t.w <= 1000 + 1e-9 && t.y + t.h <= 300 + 1e-9, 'inside the frame')
    for (const a of tiles) for (const b of tiles) if (a !== b) assert.ok(a.x + a.w <= b.x + 1e-9 || b.x + b.w <= a.x + 1e-9 || a.y + a.h <= b.y + 1e-9 || b.y + b.h <= a.y + 1e-9, 'no overlap')
    assert.deepEqual(layoutTreemap([], 100, 100), [])
  })

  test('an area card\'s numbers read back', () => {
    assert.deepEqual(areaStats('Quests run here.\n12 files, +340 −20, 5 commits\n· a.rs'), { files: 12, additions: 340, deletions: 20, commits: 5 })
    assert.deepEqual(areaStats('1 file, +3 −0, 1 commit'), { files: 1, additions: 3, deletions: 0, commits: 1 })
    assert.equal(areaStats('no numbers'), null)
  })

  test('a dependents card reads back, and the graph puts dependents left and changed areas right', () => {
    const a = impactStats('Depends on it: server/host', '84 places here depend on what the change touched (81 by importing a changed file).\nThrough: server.rs\nInto: server/core (60), server/content (24)\n• x.rs:1')!
    assert.deepEqual(a, { area: 'server/host', places: 84, imports: 81, into: [{ area: 'server/core', n: 60 }, { area: 'server/content', n: 24 }] })
    const b = impactStats('Depends on it: tools/sim', '1 place here depends on what the change touched.\nInto: server/core (1)')!
    assert.equal(b.imports, 0)
    assert.equal(impactStats('server/app', 'the model\'s own reading'), null, 'only scanned dependents count')
    const l = layoutImpact([{ id: 'b', ...b }, { id: 'a', ...a }])
    assert.deepEqual(l.outside.map(o => o.name), ['server/host', 'tools/sim'], 'most places first')
    assert.deepEqual(l.inside.map(i => [i.name, i.n]), [['server/core', 61], ['server/content', 24]])
    assert.ok(l.outside.every(o => o.x < l.inside[0]!.x))
    const thick = l.edges.find(e => e.from === 'a' && e.to === 'server/core')!
    const thin = l.edges.find(e => e.from === 'b')!
    assert.ok(thick.width > thin.width, 'more places, thicker line')
  })
})
