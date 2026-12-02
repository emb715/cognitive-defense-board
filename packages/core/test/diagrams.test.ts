import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { layoutFlow, layoutSequence, parseSequence } from '../src/diagrams.ts'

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
})
