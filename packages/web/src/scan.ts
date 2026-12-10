import type { CardRole, Item } from '../../core/src/types.ts'
import { readingOrder } from './tour.ts'

// --- filters -----------------------------------------------------------------------------------

/** A kind of card to filter by: one or more roles under a plain name. */
export type CardKind = { id: string; label: string; roles: CardRole[] }

/** In the order the filter lists them, which follows the board's sections. */
export const CARD_KINDS: CardKind[] = [
  { id: 'overview', label: 'How it works', roles: ['overview'] },
  { id: 'sequence', label: 'Sequences', roles: ['sequence'] },
  { id: 'area', label: 'Areas', roles: ['area'] },
  { id: 'diff', label: 'Diffs', roles: ['diff'] },
  { id: 'impact', label: 'Impact', roles: ['impact'] },
  { id: 'decision', label: 'Decisions', roles: ['decision'] },
  { id: 'data', label: 'Data structures', roles: ['data'] },
  { id: 'boundary', label: 'Trust boundaries', roles: ['boundary'] },
  { id: 'failure', label: 'Failure modes', roles: ['failure'] },
  { id: 'invariant', label: 'Invariants', roles: ['invariant'] },
  { id: 'risk', label: 'Risks and loose ends', roles: ['risk', 'loose_end', 'follow_up'] },
  { id: 'timeline', label: 'Plan and timeline', roles: ['plan', 'timeline'] }
]

/** What the board is narrowed to. An empty filter narrows nothing. */
export type BoardFilter = { area?: string; kind?: string }

type Card = Item & { kind: 'card' }
const isCard = (item: Item): item is Card => item.kind === 'card'

export const isFiltering = (filter: BoardFilter) => Boolean(filter.area || filter.kind)

/** The areas named on the board's cards, with how many cards each, by name. */
export function areasOf(items: Item[]): Array<{ area: string; count: number }> {
  const counts = new Map<string, number>()
  for (const item of items) if (isCard(item) && item.area) counts.set(item.area, (counts.get(item.area) ?? 0) + 1)
  return [...counts].map(([area, count]) => ({ area, count })).sort((a, b) => a.area.localeCompare(b.area))
}

/** The kinds of card on the board, with how many cards each, in the order of CARD_KINDS. */
export function kindsOf(items: Item[]): Array<CardKind & { count: number }> {
  return CARD_KINDS.map(kind => ({ ...kind, count: items.filter(i => isCard(i) && i.role !== undefined && kind.roles.includes(i.role)).length })).filter(k => k.count > 0)
}

/** Whether a card passes the filter. Only cards can match; an empty filter matches every card. */
export function matchesFilter(item: Item, filter: BoardFilter): boolean {
  if (!isCard(item)) return false
  if (filter.area && item.area !== filter.area) return false
  if (filter.kind) {
    const kind = CARD_KINDS.find(k => k.id === filter.kind)
    if (!kind || item.role === undefined || !kind.roles.includes(item.role)) return false
  }
  return true
}

/** The ids of the matching cards, in reading order: the order Next and Previous step through. */
export function filterMatches(items: Item[], filter: BoardFilter): string[] {
  if (!isFiltering(filter)) return []
  const groups = new Map(items.filter(i => i.kind === 'group').map(g => [g.id, g as Item & { kind: 'group' }]))
  const found = items.filter((i): i is Card => matchesFilter(i, filter))
  // Section by section, then card by card inside each, so a step never jumps back up the board.
  const bySection = new Map<string, Card[]>()
  for (const card of found) {
    const key = card.group && groups.has(card.group) ? card.group : ''
    bySection.set(key, [...(bySection.get(key) ?? []), card])
  }
  const sectionBox = (key: string) => {
    const g = groups.get(key)
    if (g) return { x: g.x, y: g.y, w: g.w, h: g.h }
    const loose = bySection.get(key)!
    return { x: Math.min(...loose.map(c => c.x)), y: Math.min(...loose.map(c => c.y)), w: 1, h: 1 }
  }
  const sections = readingOrder([...bySection.keys()].map(key => ({ id: key, box: sectionBox(key) })))
  return sections.flatMap(s => readingOrder(bySection.get(s.id)!.map(c => ({ id: c.id, box: { x: c.x, y: c.y, w: c.w, h: c.h } }))).map(c => c.id))
}

/** Where Next (+1) or Previous (−1) lands from `at` (−1 before the first step), wrapping round. */
export function stepMatch(at: number, by: 1 | -1, count: number): number {
  if (count === 0) return -1
  if (at < 0) return by === 1 ? 0 : count - 1
  return (at + by + count) % count
}

// --- folding long cards ------------------------------------------------------------------------

/** How many lines of a long card show while it is folded. */
export const SHORT_LINES = 2
/** A single line longer than this still folds: it would wrap past the short version. */
const SHORT_CHARS = 160

const lines = (body: string) => body.split('\n').map(l => l.trim()).filter(Boolean)

/** The short version of a card's text: its first non-empty lines. */
export function shortText(body: string): string {
  return lines(body).slice(0, SHORT_LINES).join('\n')
}

/** Whether a card's text is long enough to fold: more lines than the short version, or a long one. */
export function isLong(body: string): boolean {
  const all = lines(body)
  return all.length > SHORT_LINES || all.join('\n').length > SHORT_CHARS
}

/** Whether this item folds. Cards drawn as diagrams (flows, sequences, lifecycles, maps, graphs, strips, matrices, threat models, system context, diffs) and the glossary never do. */
export function foldable(item: Item, drawn: boolean): boolean {
  return isCard(item) && !drawn && item.role !== 'diff' && item.role !== 'sequence' && item.role !== 'lifecycle' && item.role !== 'context' && item.role !== 'glossary' && isLong(item.body)
}

const expandedKey = (boardId: string) => `cdb.expanded.${boardId}`

/** The cards opened to their full text on this board, on this device. */
export function loadExpanded(storage: Pick<Storage, 'getItem'>, boardId: string): Set<string> {
  try {
    const saved: unknown = JSON.parse(storage.getItem(expandedKey(boardId)) ?? '[]')
    return new Set(Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : [])
  } catch {
    return new Set()
  }
}

export function saveExpanded(storage: Pick<Storage, 'setItem' | 'removeItem'>, boardId: string, ids: Set<string>): void {
  try {
    if (ids.size === 0) storage.removeItem(expandedKey(boardId))
    else storage.setItem(expandedKey(boardId), JSON.stringify([...ids]))
  } catch {
    // Storage full or blocked: expansion is only a view, so it simply isn't remembered.
  }
}
