import type { Item, ItemData } from './types.ts'

export type Rect = { x: number; y: number; w: number; h: number }

export const GAP = 24

/** The box an item covers, or null for items with no area of their own (arrows). */
export function boxOf(item: ItemData): Rect | null {
  switch (item.kind) {
    case 'arrow':
      return null
    case 'text': {
      const size = item.size === 'title' ? 40 : item.size === 'large' ? 26 : 16
      const lines = item.text.split('\n')
      const longest = Math.max(1, ...lines.map(line => line.length))
      return { x: item.x, y: item.y, w: Math.min(900, longest * size * 0.55 + 8), h: lines.length * size * 1.4 }
    }
    case 'stroke': {
      let maxX = 0
      let maxY = 0
      let minX = 0
      let minY = 0
      for (let i = 0; i < item.points.length; i += 2) {
        minX = Math.min(minX, item.points[i]!)
        maxX = Math.max(maxX, item.points[i]!)
        minY = Math.min(minY, item.points[i + 1]!)
        maxY = Math.max(maxY, item.points[i + 1]!)
      }
      return { x: item.x + minX, y: item.y + minY, w: maxX - minX, h: maxY - minY }
    }
    default:
      return { x: item.x, y: item.y, w: item.w, h: item.h }
  }
}

export const overlaps = (a: Rect, b: Rect, margin = 0): boolean =>
  a.x < b.x + b.w + margin && b.x < a.x + a.w + margin && a.y < b.y + b.h + margin && b.y < a.y + a.h + margin

export function boundsOf(items: ItemData[]): Rect | null {
  const boxes = items.map(boxOf).filter((b): b is Rect => b !== null)
  if (boxes.length === 0) return null
  const x = Math.min(...boxes.map(b => b.x))
  const y = Math.min(...boxes.map(b => b.y))
  const right = Math.max(...boxes.map(b => b.x + b.w))
  const bottom = Math.max(...boxes.map(b => b.y + b.h))
  return { x, y, w: right - x, h: bottom - y }
}

/**
 * The first open spot for a w×h box, starting at `start` and stepping down, then over to the next
 * column. `ignore` lists items that may be covered (the group being filled).
 */
export function freeSpot(
  items: Item[],
  w: number,
  h: number,
  start: { x: number; y: number },
  ignore: Set<string> = new Set(),
  options: { avoidGroups?: boolean } = {}
): { x: number; y: number } {
  const blockers = items
    .filter(item => !ignore.has(item.id) && (options.avoidGroups || item.kind !== 'group'))
    .map(boxOf)
    .filter((b): b is Rect => b !== null)
  for (let column = 0; column < 20; column += 1) {
    for (let row = 0; row < 40; row += 1) {
      const spot = { x: start.x + column * (w + GAP), y: start.y + row * (Math.min(h, 120) + GAP) }
      if (!blockers.some(b => overlaps({ ...spot, w, h }, b, GAP / 2))) return spot
    }
  }
  return start
}

/** How far from a point an item's box still counts as near it, in board units. */
export const NEAR = 320

/**
 * The items whose boxes come within `reach` of a point, nearest first (a box around the point is at
 * distance 0). Items with no area of their own (arrows) are never near; neither are pen strokes.
 */
export function itemsNear<T extends Item>(items: T[], point: { x: number; y: number }, reach = NEAR, limit = 12): T[] {
  const near: Array<{ item: T; distance: number }> = []
  for (const item of items) {
    if (item.kind === 'stroke') continue
    const box = boxOf(item)
    if (!box) continue
    const dx = Math.max(box.x - point.x, 0, point.x - (box.x + box.w))
    const dy = Math.max(box.y - point.y, 0, point.y - (box.y + box.h))
    const distance = Math.hypot(dx, dy)
    if (distance <= reach) near.push({ item, distance })
  }
  // A group around the point holds it, but its members say more: they go first at the same distance.
  return near.sort((a, b) => a.distance - b.distance || Number(a.item.kind === 'group') - Number(b.item.kind === 'group')).slice(0, limit).map(n => n.item)
}
