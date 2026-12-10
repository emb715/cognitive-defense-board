import { describe, expect, test } from 'vitest'
import type { Change, Item } from '../../core/src/types.ts'
import { bounds, copySelection, groupAt, pasteChanges, toEdges, toNodes } from '../src/model.ts'
import type { ItemNode } from '../src/nodes.tsx'

const note = (id: string, x: number, y: number, extra: Partial<Item> = {}): Item =>
  ({ id, kind: 'note', text: id, color: 'yellow', x, y, w: 200, h: 120, z: 1, rev: 1, ...extra }) as Item
const group = (id: string, x: number, y: number, w: number, h: number, z = -1): Item => ({ id, kind: 'group', title: id, x, y, w, h, z, rev: 1 }) as Item
const arrow = (id: string, from: string, to: string): Item => ({ id, kind: 'arrow', from, to, z: 3, rev: 1 }) as Item
const card = (id: string, x: number, y: number, forId?: string): Item =>
  ({ id, kind: 'card', title: id, body: '', by: 'agent', x, y, w: 200, h: 120, z: 2, rev: 1, ...(forId ? { for: forId } : {}) }) as Item
const stroke = (id: string): Item => ({ id, kind: 'stroke', x: 100, y: 100, points: [0, 0, -20, 30, 40, -10], color: 'ink', width: 3, z: 4, rev: 1 }) as Item

const nodesOf = (items: Item[]) => toNodes(items, new Set())

describe('toNodes', () => {
  test('places items at their position and sizes boxes', () => {
    const [n] = nodesOf([note('a', 10, 20)])
    expect(n).toMatchObject({ id: 'a', type: 'note', position: { x: 10, y: 20 }, width: 200, height: 120, zIndex: 1 })
  })

  test('places a stroke at the top-left of its points, less its width', () => {
    const [n] = nodesOf([stroke('s')])
    expect(n!.position).toEqual({ x: 100 - 20 - 3, y: 100 - 10 - 3 })
    expect(n!.connectable).toBe(false)
  })

  test('puts groups behind everything and skips arrows', () => {
    const nodes = nodesOf([group('g', 0, 0, 500, 500, 2), note('a', 10, 10), arrow('r', 'a', 'g')])
    expect(nodes.map(n => n.id)).toEqual(['g', 'a'])
    expect(nodes[0]!.zIndex).toBeLessThan(nodes[1]!.zIndex!)
  })

  test('a section moves only by its title bar, so dragging inside it pans', () => {
    const [g, n] = nodesOf([group('g', 0, 0, 500, 500, 2), note('a', 10, 10)])
    expect(g!.dragHandle).toBe('.frame-title')
    expect(n!.dragHandle).toBeUndefined()
  })

  test('keeps the selection it is given', () => {
    const nodes = toNodes([note('a', 0, 0), note('b', 300, 0)], new Set(['b']))
    expect(nodes.map(n => n.selected)).toEqual([false, true])
  })
})

describe('toEdges', () => {
  test('joins arrows by the sides that face each other', () => {
    const items = [note('a', 0, 0), note('b', 500, 0), note('c', 0, 500), arrow('ab', 'a', 'b'), arrow('ac', 'a', 'c'), arrow('ba', 'b', 'a')]
    const edges = toEdges(items, nodesOf(items), new Set(['ac']))
    const by = Object.fromEntries(edges.map(e => [e.id, e]))
    expect(by.ab).toMatchObject({ source: 'a', target: 'b', sourceHandle: 'r', targetHandle: 'l', selected: false })
    expect(by.ac).toMatchObject({ sourceHandle: 'b', targetHandle: 't', selected: true })
    expect(by.ba).toMatchObject({ sourceHandle: 'l', targetHandle: 'r' })
  })

  test('draws a result card\'s link dashed and not selectable', () => {
    const items = [note('a', 0, 0), card('r', 400, 0, 'a')]
    const [link] = toEdges(items, nodesOf(items), new Set())
    expect(link).toMatchObject({ id: 'link:r', source: 'r', target: 'a', className: 'is-derived', selectable: false, deletable: false })
  })

  test('an arrow with evidence draws as a cited edge carrying it; a plain arrow stays plain', () => {
    const items = [note('a', 0, 0), note('b', 500, 0), { ...arrow('ab', 'a', 'b'), evidence: ['git:commit:1'] }, arrow('ba', 'b', 'a')]
    const by = Object.fromEntries(toEdges(items, nodesOf(items), new Set()).map(e => [e.id, e]))
    expect(by.ab).toMatchObject({ type: 'cited', data: { evidence: ['git:commit:1'] } })
    expect(by.ba!.type).toBeUndefined()
  })

  test('an arrow with comments, or selected, draws its own label so it can show a comment badge', () => {
    const items = [note('a', 0, 0), note('b', 500, 0), note('c', 0, 500), arrow('ab', 'a', 'b'), arrow('ac', 'a', 'c'), arrow('ba', 'b', 'a')]
    const by = Object.fromEntries(toEdges(items, nodesOf(items), new Set(['ac']), new Set(['ab'])).map(e => [e.id, e]))
    expect(by.ab).toMatchObject({ type: 'cited', data: { evidence: [] } })
    expect(by.ac).toMatchObject({ type: 'cited' })
    expect(by.ba!.type).toBeUndefined()
  })

  test('skips arrows and links whose ends are missing', () => {
    const items = [note('a', 0, 0), arrow('gone', 'a', 'nowhere'), card('r', 400, 0, 'nowhere')]
    expect(toEdges(items, nodesOf(items), new Set())).toEqual([])
  })
})

describe('groupAt', () => {
  const groups = nodesOf([group('big', 0, 0, 1000, 1000), group('small', 100, 100, 300, 300), group('far', 2000, 0, 300, 300)])

  test('finds the group holding the box centre, the smallest frame winning', () => {
    expect(groupAt({ x: 150, y: 150, w: 100, h: 100 }, groups)).toBe('small')
    expect(groupAt({ x: 600, y: 600, w: 100, h: 100 }, groups)).toBe('big')
  })

  test('goes by the centre, not overlap, and can leave a group out', () => {
    expect(groupAt({ x: 950, y: 950, w: 200, h: 200 }, groups)).toBeUndefined()
    expect(groupAt({ x: 150, y: 150, w: 100, h: 100 }, groups, 'small')).toBe('big')
  })
})

test('bounds covers every box, or is null for none', () => {
  expect(bounds([])).toBeNull()
  expect(bounds([{ x: 10, y: 20, w: 30, h: 40 }, { x: -5, y: 50, w: 10, h: 10 }])).toEqual({ x: -5, y: 20, w: 45, h: 40 })
})

describe('copySelection', () => {
  const items = [
    group('g', 0, 0, 600, 400),
    note('a', 10, 10, { group: 'g' } as Partial<Item>),
    note('b', 300, 10, { group: 'g' } as Partial<Item>),
    note('c', 900, 10),
    arrow('ab', 'a', 'b'),
    arrow('bc', 'b', 'c')
  ]

  test('brings a group\'s members and the arrows among them, arrows last', () => {
    expect(copySelection(items, new Set(['g'])).map(i => i.id)).toEqual(['g', 'a', 'b', 'ab'])
  })

  test('leaves out arrows to items not copied', () => {
    expect(copySelection(items, new Set(['b', 'c'])).map(i => i.id)).toEqual(['b', 'c', 'bc'])
    expect(copySelection(items, new Set(['a'])).map(i => i.id)).toEqual(['a'])
  })
})

describe('pasteChanges', () => {
  const clip = [
    arrow('ab', 'a', 'b'),
    note('a', 10, 10, { group: 'g' } as Partial<Item>),
    note('b', 300, 10, { group: 'outside' } as Partial<Item>),
    card('r', 600, 10, 'a'),
    card('r2', 600, 300, 'elsewhere'),
    group('g', 0, 0, 500, 300)
  ]
  let n = 0
  const { changes, ids } = pasteChanges(clip, { x: 40, y: 20 }, () => `new${(n += 1)}`)
  const put = (c: Change) => (c as Extract<Change, { op: 'put' }>).item as Record<string, unknown>
  /** The copy of an item, found by its text or title (the fixtures use the old id for both). */
  const byOld = (id: string) => changes.map(put).find(i => i.text === id || i.title === id)!

  test('gives every item a new id, in clip order', () => {
    expect(ids).toEqual(['new1', 'new2', 'new3', 'new4', 'new5', 'new6'])
    expect(changes.every(c => c.op === 'put' && !('z' in c.item) && !('rev' in c.item))).toBe(true)
  })

  test('puts groups first and arrows last', () => {
    expect(changes.map(c => put(c).kind)).toEqual(['group', 'note', 'note', 'card', 'card', 'arrow'])
  })

  test('shifts positions by the offset', () => {
    expect(byOld('a')).toMatchObject({ id: 'new2', x: 50, y: 30 })
    expect(byOld('g')).toMatchObject({ id: 'new6', x: 40, y: 20 })
  })

  test('rewires arrows, groups and result links among the copies', () => {
    expect(put(changes.at(-1)!)).toMatchObject({ id: 'new1', from: 'new2', to: 'new3' })
    expect(byOld('a').group).toBe('new6')
    expect(byOld('b').group).toBeUndefined()
    expect(byOld('r').for).toBe('new2')
    expect(byOld('r2').for).toBe('elsewhere')
  })
})
