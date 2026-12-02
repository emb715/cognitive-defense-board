import { GAP } from './geometry.ts'
import { uid } from './ids.ts'
import { clean, InvalidChange, NOTE_SIZE } from './sanitize.ts'
import { LAYOUTS, LIMITS, NOTE_COLORS, type ItemData, type Layout, type NoteColor, type PlanSpec } from './types.ts'

type Placed = ItemData & { id: string }

/** Check and trim a plan from any source (a chat's tool call, a model reply, the web form). */
export function normalizePlan(raw: unknown): PlanSpec {
  if (!raw || typeof raw !== 'object') throw new InvalidChange('a plan is an object')
  const input = raw as Record<string, unknown>
  const layout = LAYOUTS.includes(input.layout as Layout) ? (input.layout as Layout) : 'route'
  const sections = (Array.isArray(input.sections) ? input.sections : [])
    .slice(0, LIMITS.sections)
    .map(section => {
      const s = (section ?? {}) as Record<string, unknown>
      return {
        title: clean(s.title, LIMITS.title),
        notes: (Array.isArray(s.notes) ? s.notes : [])
          .slice(0, LIMITS.notesPerSection)
          .map(note => {
            const n = (typeof note === 'string' ? { text: note } : note ?? {}) as Record<string, unknown>
            return {
              text: clean(n.text, LIMITS.text),
              action: n.action === true || undefined,
              owner: clean(n.owner, 40) || undefined,
              due: clean(n.due, 40) || undefined,
              color: NOTE_COLORS.includes(n.color as NoteColor) ? (n.color as NoteColor) : undefined
            }
          })
          .filter(note => note.text)
      }
    })
    .filter(section => section.title || section.notes.length > 0)
  if (sections.length === 0) throw new InvalidChange('a plan needs at least one section')
  return {
    name: clean(input.name, LIMITS.name) || clean(input.title, LIMITS.name) || 'New plan',
    layout,
    title: clean(input.title, LIMITS.title) || undefined,
    center: clean(input.center, LIMITS.text) || undefined,
    sections
  }
}

const SECTION_COLORS: NoteColor[] = ['yellow', 'blue', 'green', 'peach', 'purple', 'pink']
const PAD = GAP
const HEAD = 56

/** One section as a group with its notes in a grid of `cols` columns. Returns the group's size. */
function section(spec: PlanSpec['sections'][number], index: number, x: number, y: number, cols: number, step?: number): { items: Placed[]; w: number; h: number; id: string } {
  const id = uid('i')
  const color = SECTION_COLORS[index % SECTION_COLORS.length]!
  const rows = Math.max(1, Math.ceil(spec.notes.length / cols))
  const usedCols = Math.max(1, Math.min(cols, spec.notes.length))
  const w = PAD * 2 + usedCols * NOTE_SIZE.w + (usedCols - 1) * GAP
  const h = HEAD + PAD + rows * NOTE_SIZE.h + (rows - 1) * GAP
  const items: Placed[] = [{ id, kind: 'group', title: spec.title || `Part ${index + 1}`, color, step, x, y, w, h }]
  spec.notes.forEach((note, n) => {
    const nx = x + PAD + (n % cols) * (NOTE_SIZE.w + GAP)
    const ny = y + HEAD + Math.floor(n / cols) * (NOTE_SIZE.h + GAP)
    items.push(
      note.action
        ? { id: uid('i'), kind: 'action', text: note.text, owner: note.owner, due: note.due, group: id, x: nx, y: ny, ...NOTE_SIZE }
        : { id: uid('i'), kind: 'note', text: note.text, color: note.color ?? color, group: id, x: nx, y: ny, ...NOTE_SIZE }
    )
  })
  return { items, w, h, id }
}

/** Lay a plan out on an empty board, top-left at (0, 0). Deterministic apart from ids. */
export function layoutPlan(plan: PlanSpec): Placed[] {
  const out: Placed[] = []
  const heading = plan.title ?? plan.name
  out.push({ id: uid('i'), kind: 'text', text: heading, size: 'title', x: 0, y: -110 })

  if (plan.layout === 'columns') {
    let x = 0
    plan.sections.forEach((spec, index) => {
      const placed = section(spec, index, x, 0, 1)
      out.push(...placed.items)
      x += placed.w + GAP * 2
    })
    return out
  }

  if (plan.layout === 'map') {
    const placed = plan.sections.map((spec, index) => section(spec, index, 0, 0, 2))
    const radius = Math.max(420, ...placed.map(p => Math.max(p.w, p.h))) + 80
    const center: Placed = { id: uid('i'), kind: 'note', text: plan.center ?? heading, color: 'yellow', x: -130, y: -80, w: 260, h: 160 }
    out.push(center)
    placed.forEach((p, index) => {
      const angle = -Math.PI / 2 + (index * 2 * Math.PI) / placed.length
      const cx = Math.cos(angle) * radius * 1.25
      const cy = Math.sin(angle) * radius
      const dx = Math.round(cx - p.w / 2)
      const dy = Math.round(cy - p.h / 2)
      out.push(...p.items.map(item => ('x' in item ? { ...item, x: item.x + dx, y: item.y + dy } : item)))
      out.push({ id: uid('i'), kind: 'arrow', from: center.id, to: p.id })
    })
    // Keep the heading clear of the top section.
    const top = Math.min(...out.filter(i => 'y' in i && i.kind !== 'text').map(i => (i as { y: number }).y))
    out[0] = { ...(out[0] as Placed & { kind: 'text' }), x: -200, y: top - 110 }
    return out
  }

  // Route: stops left to right, snaking back on the next row, joined in order.
  const perRow = 4
  const placed = plan.sections.map((spec, index) => section(spec, index, 0, 0, spec.notes.length > 4 ? 2 : 1, index + 1))
  const rowHeights: number[] = []
  placed.forEach((p, index) => {
    const row = Math.floor(index / perRow)
    rowHeights[row] = Math.max(rowHeights[row] ?? 0, p.h + (index % 2 ? 60 : 0))
  })
  const colWidth = Math.max(...placed.map(p => p.w)) + GAP * 6
  let previous: string | null = null
  placed.forEach((p, index) => {
    const row = Math.floor(index / perRow)
    const slot = index % perRow
    const col = row % 2 === 0 ? slot : perRow - 1 - slot
    const dx = col * colWidth
    const dy = rowHeights.slice(0, row).reduce((sum, h) => sum + h + GAP * 6, 0) + (index % 2 ? 60 : 0)
    out.push(...p.items.map(item => ('x' in item ? { ...item, x: item.x + dx, y: item.y + dy } : item)))
    if (previous) out.push({ id: uid('i'), kind: 'arrow', from: previous, to: p.id })
    previous = p.id
  })
  return out
}
