import { CARD_ROLES, DEFENSE_STATUSES, DIAGRAM_KINDS, LIMITS, NOTE_COLORS, type CardRole, type DefenseStatus, type DiagramKind, type ItemData, type NoteColor, type Placed, type Progress } from './types.ts'

export class InvalidChange extends Error {}

/** Collapse whitespace and cut to a limit. Keeps line breaks when `lines` is set. */
export function clean(value: unknown, limit: number, lines = false): string {
  const text = String(value ?? '')
  const tidy = lines
    ? text.replace(/\r\n?/g, '\n').replace(/[^\S\n]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
    : text.replace(/\s+/g, ' ').trim()
  return tidy.slice(0, limit)
}

const num = (value: unknown, fallback: number, min = -1e6, max = 1e6): number => {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

const color = (value: unknown): NoteColor => (NOTE_COLORS.includes(value as NoteColor) ? (value as NoteColor) : 'yellow')
const optional = (value: unknown, limit: number): string | undefined => {
  const text = clean(value, limit)
  return text ? text : undefined
}
const groupRef = (value: unknown): string | undefined => (typeof value === 'string' && value ? value.slice(0, 64) : undefined)

/** Evidence record ids a card cites: strings, deduped, at most 40. */
const evidenceIds = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) return undefined
  const ids = [...new Set(value.filter((v): v is string => typeof v === 'string' && v.length > 0 && v.length <= 300))].slice(0, 40)
  return ids.length ? ids : undefined
}

const progress = (value: unknown): Progress | undefined => {
  if (!value || typeof value !== 'object') return undefined
  const p = value as Record<string, unknown>
  if (p.state !== 'working' && p.state !== 'done' && p.state !== 'failed') return undefined
  return { state: p.state, detail: optional(p.detail, 200), at: num(p.at, Date.now(), 0, 1e15) }
}

/** Hand-placed diagram parts: up to 80, short ids, positions inside a generous drawing. */
const placedParts = (value: unknown): Placed | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const out: Placed = {}
  for (const [id, at] of Object.entries(value as Record<string, unknown>).slice(0, 80)) {
    if (!id || id.length > 200 || !at || typeof at !== 'object') continue
    const p = at as Record<string, unknown>
    out[id] = { x: Math.round(num(p.x, 0, 0, 20000)), y: Math.round(num(p.y, 0, 0, 20000)) }
  }
  return Object.keys(out).length ? out : undefined
}

export const NOTE_SIZE = { w: 200, h: 120 }
export const CARD_SIZE = { w: 320, h: 220 }

/** Turn untrusted input into a well-formed item, or throw. Never trusts a client's shape. */
export function sanitizeItem(raw: Record<string, unknown>): ItemData {
  const box = (w: number, h: number) => ({
    x: num(raw.x, 0),
    y: num(raw.y, 0),
    w: num(raw.w, w, 40, 4000),
    h: num(raw.h, h, 30, 4000)
  })
  switch (raw.kind) {
    case 'note':
      return { kind: 'note', ...box(NOTE_SIZE.w, NOTE_SIZE.h), text: clean(raw.text, LIMITS.text), color: color(raw.color), group: groupRef(raw.group), progress: progress(raw.progress) }
    case 'action':
      return {
        kind: 'action',
        ...box(NOTE_SIZE.w, NOTE_SIZE.h),
        text: clean(raw.text, LIMITS.text),
        owner: optional(raw.owner, 40),
        due: optional(raw.due, 40),
        done: raw.done === true ? true : undefined,
        group: groupRef(raw.group),
        progress: progress(raw.progress)
      }
    case 'text':
      return {
        kind: 'text',
        x: num(raw.x, 0),
        y: num(raw.y, 0),
        text: clean(raw.text, LIMITS.text * 2, true),
        size: raw.size === 'title' || raw.size === 'large' ? raw.size : 'body',
        group: groupRef(raw.group)
      }
    case 'group':
      return {
        kind: 'group',
        ...box(480, 320),
        title: clean(raw.title, LIMITS.title),
        color: raw.color === undefined ? undefined : color(raw.color),
        step: typeof raw.step === 'number' ? num(raw.step, 0, 0, 999) : undefined
      }
    case 'arrow': {
      const from = groupRef(raw.from)
      const to = groupRef(raw.to)
      if (!from || !to || from === to) throw new InvalidChange('an arrow needs two different ends')
      return { kind: 'arrow', from, to, label: optional(raw.label, LIMITS.title), evidence: evidenceIds(raw.evidence) }
    }
    case 'card':
      return {
        kind: 'card',
        ...box(CARD_SIZE.w, CARD_SIZE.h),
        title: clean(raw.title, LIMITS.title),
        body: clean(raw.body, LIMITS.cardBody, true),
        for: groupRef(raw.for),
        by: raw.by === 'agent' || raw.by === 'you' ? raw.by : 'claude',
        group: groupRef(raw.group),
        role: CARD_ROLES.includes(raw.role as CardRole) ? (raw.role as CardRole) : undefined,
        evidence: evidenceIds(raw.evidence),
        area: optional(raw.area, 120),
        status: DEFENSE_STATUSES.includes(raw.status as DefenseStatus) ? (raw.status as DefenseStatus) : undefined,
        diagram: DIAGRAM_KINDS.includes(raw.diagram as DiagramKind) ? (raw.diagram as DiagramKind) : undefined,
        placed: placedParts(raw.placed)
      }
    case 'stroke': {
      const points = Array.isArray(raw.points) ? raw.points.slice(0, 4000).map(p => num(p, 0)) : []
      if (points.length < 4 || points.length % 2 !== 0) throw new InvalidChange('a stroke needs at least two points')
      return {
        kind: 'stroke',
        x: num(raw.x, 0),
        y: num(raw.y, 0),
        points,
        color: typeof raw.color === 'string' && /^#[0-9a-f]{6}$|^[a-z]{3,12}$/i.test(raw.color) ? raw.color : 'ink',
        width: num(raw.width, 3, 1, 24)
      }
    }
    default:
      throw new InvalidChange(`unknown item kind ${JSON.stringify(raw.kind)}`)
  }
}

/** Drop undefined fields so stored JSON stays small and comparisons stay stable. */
export function compact<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T
}
