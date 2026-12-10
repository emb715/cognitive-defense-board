import type { Item } from '../../core/src/types.ts'
import type { Box } from './model.ts'

/** One stop on a guided tour: what to zoom to, and what stays lit while there. */
export type TourStop = {
  /** The node the view fits to. */
  id: string
  title: string
  /** The nodes shown at full strength; the rest of the board dims. */
  focus: string[]
}

type Boxed = { id: string; box: Box }

/**
 * Reading order: rows top to bottom, each row left to right. A box joins the current row when it
 * starts above the middle of the row's shortest box, so sections laid side by side read as one row
 * even when their tops differ a little.
 */
export function readingOrder<T extends Boxed>(boxes: T[]): T[] {
  const sorted = [...boxes].sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x)
  const rows: { cut: number; members: T[] }[] = []
  for (const item of sorted) {
    const row = rows.at(-1)
    if (row && item.box.y < row.cut) {
      row.members.push(item)
      row.cut = Math.min(row.cut, item.box.y + item.box.h / 2)
    } else rows.push({ cut: item.box.y + item.box.h / 2, members: [item] })
  }
  return rows.flatMap(row => row.members.sort((a, b) => a.box.x - b.box.x))
}

const boxOf = (item: Item): Box | null => ('w' in item && 'x' in item ? { x: item.x, y: item.y, w: item.w, h: item.h } : null)

/**
 * The stops of a tour of this board. With groups, one stop per group in reading order; a group of
 * sequence walk-throughs gives each sequence card its own stop. Without groups, one stop per card.
 */
export function tourStops(items: Item[]): TourStop[] {
  const groups = items.filter((i): i is Item & { kind: 'group' } => i.kind === 'group')
  if (groups.length === 0) {
    const cards = items.flatMap(i => {
      const box = i.kind === 'card' ? boxOf(i) : null
      return box && i.kind === 'card' ? [{ id: i.id, box, title: i.title }] : []
    })
    return readingOrder(cards).map(c => ({ id: c.id, title: c.title, focus: [c.id] }))
  }
  const members = new Map<string, Item[]>()
  for (const item of items) {
    if (!('group' in item) || !item.group) continue
    members.set(item.group, [...(members.get(item.group) ?? []), item])
  }
  const stops: TourStop[] = []
  for (const group of readingOrder(groups.map(g => ({ id: g.id, box: boxOf(g)!, group: g })))) {
    const inside = members.get(group.id) ?? []
    const sequences = inside.filter((i): i is Item & { kind: 'card' } => i.kind === 'card' && i.role === 'sequence')
    if (sequences.length > 0) {
      const ordered = readingOrder(sequences.map(card => ({ id: card.id, box: boxOf(card)!, card })))
      for (const { card } of ordered) stops.push({ id: card.id, title: `${group.group.title}: ${card.title}`, focus: [group.id, card.id] })
      continue
    }
    stops.push({ id: group.id, title: group.group.title, focus: [group.id, ...inside.map(i => i.id)] })
  }
  return stops
}
