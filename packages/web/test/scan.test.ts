import { describe, expect, test } from 'vitest'
import type { Item } from '../../core/src/types.ts'
import { areasOf, filterMatches, foldable, isFiltering, isLong, kindsOf, loadExpanded, matchesFilter, saveExpanded, shortText, stepMatch } from '../src/scan.ts'

const group = (id: string, x: number, y: number, w = 900, h = 300): Item => ({ id, kind: 'group', title: id, x, y, w, h, z: -1, rev: 1 }) as Item
const card = (id: string, x: number, y: number, extra: Record<string, unknown> = {}): Item =>
  ({ id, kind: 'card', title: id, body: '', by: 'agent', x, y, w: 200, h: 120, z: 2, rev: 1, ...extra }) as Item
const note = (id: string): Item => ({ id, kind: 'note', text: id, color: 'yellow', x: 0, y: 0, w: 200, h: 120, z: 1, rev: 1 }) as Item

const board: Item[] = [
  group('Decisions', 0, 800),
  group('Risks', 0, 1200),
  group('Change map', 0, 0),
  card('d2', 300, 840, { group: 'Decisions', role: 'decision', area: 'core' }),
  card('d1', 20, 840, { group: 'Decisions', role: 'decision', area: 'web' }),
  card('r1', 20, 1240, { group: 'Risks', role: 'risk', area: 'core' }),
  card('l1', 300, 1240, { group: 'Risks', role: 'loose_end', area: 'web' }),
  card('a1', 20, 40, { group: 'Change map', role: 'area', area: 'core' }),
  card('a2', 300, 40, { group: 'Change map', role: 'area', area: 'web' }),
  note('n1')
]

describe('the filter choices', () => {
  test('areas come from the cards, once each, with counts, by name', () => {
    expect(areasOf(board)).toEqual([
      { area: 'core', count: 3 },
      { area: 'web', count: 3 }
    ])
  })

  test('kinds list only what the board has, grouping related roles', () => {
    const kinds = kindsOf(board).map(k => [k.id, k.count])
    expect(kinds).toEqual([
      ['area', 2],
      ['decision', 2],
      ['risk', 2]
    ])
  })
})

describe('matching', () => {
  test('an empty filter is not filtering and matches nothing to step through', () => {
    expect(isFiltering({})).toBe(false)
    expect(filterMatches(board, {})).toEqual([])
  })

  test('by area, by kind, and by both', () => {
    expect(new Set(filterMatches(board, { area: 'core' }))).toEqual(new Set(['a1', 'd2', 'r1']))
    expect(new Set(filterMatches(board, { kind: 'risk' }))).toEqual(new Set(['r1', 'l1']))
    expect(filterMatches(board, { area: 'web', kind: 'decision' })).toEqual(['d1'])
  })

  test('only cards match; an unknown kind matches nothing', () => {
    expect(matchesFilter(note('n'), {})).toBe(false)
    expect(matchesFilter(board[3]!, { kind: 'nonsense' })).toBe(false)
  })

  test('matches come in reading order: section by section, then across each section', () => {
    expect(filterMatches(board, { area: 'web' })).toEqual(['a2', 'd1', 'l1'])
    expect(filterMatches(board, { kind: 'decision' })).toEqual(['d1', 'd2'])
  })
})

describe('stepping through matches', () => {
  test('Next starts at the first, Previous at the last, and both wrap', () => {
    expect(stepMatch(-1, 1, 3)).toBe(0)
    expect(stepMatch(-1, -1, 3)).toBe(2)
    expect(stepMatch(2, 1, 3)).toBe(0)
    expect(stepMatch(0, -1, 3)).toBe(2)
    expect(stepMatch(0, 1, 0)).toBe(-1)
  })
})

describe('folding long cards', () => {
  test('the short version is the first two non-empty lines', () => {
    expect(shortText('One\n\nTwo\nThree')).toBe('One\nTwo')
  })

  test('long means more lines than the short version, or one very long line', () => {
    expect(isLong('One\nTwo')).toBe(false)
    expect(isLong('One\nTwo\nThree')).toBe(true)
    expect(isLong('x'.repeat(200))).toBe(true)
  })

  test('diagram cards never fold, nor do notes or short cards', () => {
    const long = 'a\nb\nc\nd'
    expect(foldable(card('c', 0, 0, { body: long, role: 'decision' }), false)).toBe(true)
    expect(foldable(card('c', 0, 0, { body: long, role: 'area' }), true)).toBe(false)
    expect(foldable(card('c', 0, 0, { body: long, role: 'diff' }), false)).toBe(false)
    expect(foldable(card('c', 0, 0, { body: long, role: 'sequence' }), false)).toBe(false)
    expect(foldable(card('c', 0, 0, { body: 'short' }), false)).toBe(false)
    expect(foldable(note('n'), false)).toBe(false)
  })

  test('opened cards are remembered per board, and a bad saved value reads as none', () => {
    const store = new Map<string, string>()
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) }
    saveExpanded(storage, 'b1', new Set(['x', 'y']))
    expect(loadExpanded(storage, 'b1')).toEqual(new Set(['x', 'y']))
    expect(loadExpanded(storage, 'b2')).toEqual(new Set())
    saveExpanded(storage, 'b1', new Set())
    expect(store.has('cdb.expanded.b1')).toBe(false)
    store.set('cdb.expanded.b3', '{not json')
    expect(loadExpanded(storage, 'b3')).toEqual(new Set())
  })
})
