import { MarkerType, type Edge } from '@xyflow/react'
import type { Change, Item, ItemData } from '../../core/src/types.ts'
import type { ItemNode } from './nodes.tsx'

export type Box = { x: number; y: number; w: number; h: number }

/** Where a stroke's node sits: its points are relative to (x, y) and may run left or up. */
export function strokeOrigin(item: Item & { kind: 'stroke' }): { x: number; y: number } {
  const xs = item.points.filter((_, i) => i % 2 === 0)
  const ys = item.points.filter((_, i) => i % 2 === 1)
  return { x: item.x + Math.min(...xs) - item.width, y: item.y + Math.min(...ys) - item.width }
}

export function positionOf(item: Item): { x: number; y: number } | null {
  if (item.kind === 'arrow') return null
  if (item.kind === 'stroke') return strokeOrigin(item)
  return { x: item.x, y: item.y }
}

/** The item's x/y for a node dropped at `position`. */
export function itemPosition(item: Item, position: { x: number; y: number }): { x: number; y: number } {
  if (item.kind !== 'stroke') return { x: Math.round(position.x), y: Math.round(position.y) }
  const origin = strokeOrigin(item)
  return { x: Math.round(item.x + position.x - origin.x), y: Math.round(item.y + position.y - origin.y) }
}

export function toNodes(items: Item[], selected: Set<string>): ItemNode[] {
  const nodes: ItemNode[] = []
  for (const item of items) {
    const position = positionOf(item)
    if (!position) continue
    const sized = 'w' in item ? { width: item.w, height: item.h } : {}
    nodes.push({
      id: item.id,
      type: item.kind,
      position,
      data: { item },
      ...sized,
      // Groups stay behind everything; within each layer, the stored order.
      zIndex: item.kind === 'group' ? -100000 + item.z : item.z,
      selected: selected.has(item.id),
      ...(item.kind === 'stroke' ? { connectable: false } : {}),
      // A section moves by its title bar only: dragging inside it pans, so a pan can't drag a whole section away.
      ...(item.kind === 'group' ? { dragHandle: '.frame-title' } : {})
    })
  }
  return nodes
}

const centre = (b: Box) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 })

/** The sides of two boxes that face each other, so an arrow runs the short way. */
function sides(a: Box, b: Box): [string, string] {
  const ca = centre(a)
  const cb = centre(b)
  const dx = cb.x - ca.x
  const dy = cb.y - ca.y
  if (Math.abs(dx) * (a.h + b.h) >= Math.abs(dy) * (a.w + b.w)) return dx >= 0 ? ['r', 'l'] : ['l', 'r']
  return dy >= 0 ? ['b', 't'] : ['t', 'b']
}

export function boxOfNode(node: ItemNode | undefined): Box | null {
  if (!node) return null
  return { x: node.position.x, y: node.position.y, w: node.measured?.width ?? node.width ?? 200, h: node.measured?.height ?? node.height ?? 60 }
}

/** `commented` arrows (and selected ones, to start a thread) draw their own label with a comment badge. */
export function toEdges(items: Item[], nodes: ItemNode[], selected: Set<string>, commented: Set<string> = new Set()): Edge[] {
  const byId = new Map(nodes.map(n => [n.id, n]))
  const edges: Edge[] = []
  for (const item of items) {
    const isArrow = item.kind === 'arrow'
    const isLink = item.kind === 'card' && item.for && byId.has(item.for)
    if (!isArrow && !isLink) continue
    const from = isArrow ? item.from : item.id
    const to = isArrow ? item.to : (item as Item & { kind: 'card' }).for!
    const a = boxOfNode(byId.get(from))
    const b = boxOfNode(byId.get(to))
    if (!a || !b) continue
    const [sourceHandle, targetHandle] = sides(a, b)
    edges.push(
      isArrow
        ? {
            id: item.id,
            source: from,
            target: to,
            sourceHandle,
            targetHandle,
            label: item.label,
            // An arrow with evidence draws its sources, one with comments its badge; a plain one stays a plain edge.
            ...(item.evidence?.length || commented.has(item.id) || selected.has(item.id) ? { type: 'cited', data: { evidence: item.evidence ?? [] } } : {}),
            markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18 },
            selected: selected.has(item.id)
          }
        : {
            // A result's link to what it answers: drawn, not an item of its own.
            id: `link:${item.id}`,
            source: from,
            target: to,
            sourceHandle,
            targetHandle,
            className: 'is-derived',
            selectable: false,
            deletable: false,
            focusable: false
          }
    )
  }
  return edges
}

/** The group whose frame holds this box's centre, front-most first. */
export function groupAt(box: Box, groups: ItemNode[], except?: string): string | undefined {
  const c = centre(box)
  const hits = groups
    .filter(g => g.id !== except)
    .map(g => ({ g, b: boxOfNode(g)! }))
    .filter(({ b }) => c.x >= b.x && c.x <= b.x + b.w && c.y >= b.y && c.y <= b.y + b.h)
    .sort((p, q) => q.b.w * q.b.h - p.b.w * p.b.h)
  return hits.at(-1)?.g.id
}

export function bounds(boxes: Box[]): Box | null {
  if (boxes.length === 0) return null
  const x = Math.min(...boxes.map(b => b.x))
  const y = Math.min(...boxes.map(b => b.y))
  return { x, y, w: Math.max(...boxes.map(b => b.x + b.w)) - x, h: Math.max(...boxes.map(b => b.y + b.h)) - y }
}

// --- clipboard ---------------------------------------------------------------------------------

export const CLIP_PREFIX = 'cognitive-defense-board/items:'

/** The selected items, the members of selected groups, and the arrows among them. */
export function copySelection(items: Item[], ids: Set<string>): Item[] {
  const wanted = new Set(ids)
  for (const item of items) if ('group' in item && item.group && wanted.has(item.group)) wanted.add(item.id)
  const picked = items.filter(item => wanted.has(item.id) && item.kind !== 'arrow')
  const pickedIds = new Set(picked.map(i => i.id))
  const arrows = items.filter(item => item.kind === 'arrow' && pickedIds.has(item.from) && pickedIds.has(item.to))
  return [...picked, ...arrows]
}

/** Put copies down with new ids, shifted, with groups, arrows and result links rewired among themselves. */
export function pasteChanges(clip: Item[], offset: { x: number; y: number }, newId: () => string): { changes: Change[]; ids: string[] } {
  const ids = new Map(clip.map(item => [item.id, newId()]))
  const changes: Change[] = []
  for (const item of clip) {
    const { id, z: _z, rev: _rev, ...data } = item
    const copy: Record<string, unknown> = { ...data, id: ids.get(id) }
    if ('x' in data) {
      copy.x = data.x + offset.x
      copy.y = data.y + offset.y
    }
    if (data.kind === 'arrow') {
      copy.from = ids.get(data.from)
      copy.to = ids.get(data.to)
    }
    if ('group' in data && data.group) copy.group = ids.get(data.group) ?? undefined
    if (data.kind === 'card' && data.for) copy.for = ids.get(data.for) ?? data.for
    changes.push({ op: 'put', item: copy as unknown as ItemData & { id: string } })
  }
  // Groups first so members can name them; arrows last so both ends exist.
  const rank = (c: Change) => (c.op === 'put' ? (c.item.kind === 'group' ? 0 : c.item.kind === 'arrow' ? 2 : 1) : 1)
  changes.sort((a, b) => rank(a) - rank(b))
  return { changes, ids: [...ids.values()] }
}

export const shortId = () => `i_${Math.random().toString(36).slice(2, 12)}`

/** Readiness off: the board only explains, so no defended / shaky marks and no study cards. */
export function withoutStandings(items: Item[]): Item[] {
  return items
    .filter(i => !(i.kind === 'card' && i.role === 'study') && !(i.kind === 'group' && i.title === 'Study cards'))
    .map(i => (i.kind === 'card' && i.status ? { ...i, status: undefined } : i))
}
