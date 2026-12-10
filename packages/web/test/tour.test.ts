import { describe, expect, test } from 'vitest'
import type { Item } from '../../core/src/types.ts'
import { readingOrder, tourStops } from '../src/tour.ts'

const group = (id: string, x: number, y: number, w = 400, h = 300): Item => ({ id, kind: 'group', title: id, x, y, w, h, z: -1, rev: 1 }) as Item
const card = (id: string, x: number, y: number, extra: Record<string, unknown> = {}): Item =>
  ({ id, kind: 'card', title: id, body: '', by: 'agent', x, y, w: 200, h: 120, z: 2, rev: 1, ...extra }) as Item
const note = (id: string, x: number, y: number, extra: Record<string, unknown> = {}): Item =>
  ({ id, kind: 'note', text: id, color: 'yellow', x, y, w: 200, h: 120, z: 1, rev: 1, ...extra }) as Item

describe('readingOrder', () => {
  test('reads rows top to bottom, each row left to right', () => {
    const at = (id: string, x: number, y: number) => ({ id, box: { x, y, w: 100, h: 100 } })
    const order = readingOrder([at('d', 0, 400), at('b', 300, 0), at('c', 0, 200), at('a', 0, 0)])
    expect(order.map(b => b.id)).toEqual(['a', 'b', 'c', 'd'])
  })

  test('boxes side by side with slightly different tops share a row', () => {
    const order = readingOrder([
      { id: 'right', box: { x: 500, y: 0, w: 100, h: 300 } },
      { id: 'left', box: { x: 0, y: 20, w: 100, h: 300 } },
      { id: 'under', box: { x: 0, y: 400, w: 100, h: 100 } }
    ])
    expect(order.map(b => b.id)).toEqual(['left', 'right', 'under'])
  })
})

describe('tourStops', () => {
  test('one stop per group in reading order, lighting the group and its members', () => {
    const items = [group('Decisions', 0, 800), group('Summary', 0, 0), group('How it works', 0, 400), group('Change map', 500, 800), card('c1', 20, 60, { group: 'Summary' })]
    const stops = tourStops(items)
    expect(stops.map(s => s.title)).toEqual(['Summary', 'How it works', 'Decisions', 'Change map'])
    expect(stops[0]).toEqual({ id: 'Summary', title: 'Summary', focus: ['Summary', 'c1'] })
  })

  test('each sequence card is a stop of its own, in reading order', () => {
    const items = [
      group('Summary', 0, 0),
      group('Sequences', 0, 400, 900, 600),
      card('Login', 20, 460, { group: 'Sequences', role: 'sequence' }),
      card('Logout', 460, 460, { group: 'Sequences', role: 'sequence' }),
      card('Refresh', 20, 700, { group: 'Sequences', role: 'sequence' }),
      group('Timeline', 0, 1100)
    ]
    const stops = tourStops(items)
    expect(stops.map(s => s.title)).toEqual(['Summary', 'Sequences: Login', 'Sequences: Logout', 'Sequences: Refresh', 'Timeline'])
    expect(stops[1]).toEqual({ id: 'Login', title: 'Sequences: Login', focus: ['Sequences', 'Login'] })
  })

  test('a board without groups tours its cards', () => {
    const stops = tourStops([card('second', 0, 300), note('n', 0, 0), card('first', 0, 0)])
    expect(stops.map(s => s.id)).toEqual(['first', 'second'])
  })

  test('an empty board has no stops', () => {
    expect(tourStops([note('n', 0, 0)])).toEqual([])
  })
})
