/**
 * Diagram geometry, shared by the defense brief (SVG text) and the board (React SVG): the parts of
 * "How it works" laid out by how data flows, and sequence walk-throughs as lifelines. Pure: no
 * markup, no escaping; each renderer draws these shapes its own way.
 */
import type { ThreatInput } from './context-diagrams.ts'
import type { DiagramKind, Placed } from './types.ts'

export type FlowInput = {
  parts: Array<{ id: string; name: string; does: string }>
  flows: Array<{ from: string; to: string; label: string }>
  /** Parts you dragged by hand; the rest keep their place by flow. */
  placed?: Placed
}
export type FlowLayout = {
  width: number
  height: number
  box: { w: number; h: number }
  nodes: Array<{ id: string; x: number; y: number; name: string; lines: string[] }>
  /** One per flow, in order: the curve, and where its numbered badge sits. */
  edges: Array<{ n: number; from: string; to: string; label: string; path: string; badge: { x: number; y: number } }>
}

/** Split text into at most `lines` lines of `max` characters, the last cut with an ellipsis. */
export function wrapText(text: string, max: number, lines: number): string[] {
  const out: string[] = []
  let cur = ''
  for (const w of text.split(/\s+/).filter(Boolean)) {
    if ((cur + ' ' + w).trim().length > max) {
      if (cur) out.push(cur)
      cur = w
    } else cur = (cur + ' ' + w).trim()
  }
  if (cur) out.push(cur)
  if (out.length > lines) out.splice(lines - 1, out.length, `${out[lines - 1]!.slice(0, max - 1)}…`)
  return out
}

const short = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** Parts in columns by longest path from the sources (left to right), flows as curves. */
export function layoutFlow(d: FlowInput): FlowLayout {
  const ids = d.parts.map(p => p.id)
  const incoming = new Map(ids.map(id => [id, d.flows.filter(f => f.to === id && f.from !== id).length]))
  const rank = new Map<string, number>()
  const sources = ids.filter(id => incoming.get(id) === 0)
  if (sources.length === 0 && ids[0]) sources.push(ids[0])
  for (const id of sources) rank.set(id, 0)
  // Longest path from the sources, guarded against cycles by a pass limit.
  for (let pass = 0; pass < ids.length; pass += 1) {
    let moved = false
    for (const f of d.flows) {
      const r = rank.get(f.from)
      if (r === undefined) continue
      if ((rank.get(f.to) ?? -1) < r + 1 && r + 1 < ids.length) {
        rank.set(f.to, r + 1)
        moved = true
      }
    }
    if (!moved) break
  }
  for (const id of ids) if (!rank.has(id)) rank.set(id, 0)
  const ranked: string[][] = []
  for (const id of ids) (ranked[rank.get(id)!] ??= []).push(id)
  // Ranks can skip a number when flows loop; an empty column would leave a hole (and NaN sizes).
  const columns = Array.from(ranked, c => c ?? []).filter(c => c.length)
  const W = 200
  const H = 78
  const GX = 110
  const GY = 34
  const pos = new Map<string, { x: number; y: number }>()
  const tallest = Math.max(0, ...columns.map(c => c.length))
  columns.forEach((col, c) => {
    const offset = ((tallest - col.length) * (H + GY)) / 2
    col.forEach((id, r) => pos.set(id, { x: 20 + c * (W + GX), y: 20 + offset + r * (H + GY) }))
  })
  for (const [id, at] of Object.entries(d.placed ?? {})) if (pos.has(id)) pos.set(id, { x: Math.max(0, at.x), y: Math.max(0, at.y) })
  // The drawing grows to hold a part dragged past its edge (the extra 30 below leaves room for loops back).
  const placedRight = Math.max(0, ...[...pos.values()].map(p => p.x + W + 20))
  const placedBottom = Math.max(0, ...[...pos.values()].map(p => p.y + H + 50))
  const width = Math.max(40 + columns.length * W + Math.max(0, columns.length - 1) * GX, placedRight)
  const height = Math.max(40 + tallest * H + Math.max(0, tallest - 1) * GY + 30, placedBottom)
  const edges: FlowLayout['edges'] = []
  d.flows.forEach((f, i) => {
    const a = pos.get(f.from)
    const b = pos.get(f.to)
    if (!a || !b) return
    const back = b.x <= a.x
    const x1 = back ? a.x + W / 2 : a.x + W
    const y1 = back ? a.y + H : a.y + H / 2
    const x2 = back ? b.x + W / 2 : b.x
    const y2 = back ? b.y + H : b.y + H / 2
    const [cx1, cy1, cx2, cy2] = back ? [x1, y1 + 60, x2, y2 + 60] : [x1 + GX / 2, y1, x2 - GX / 2, y2]
    const path = back ? `M${x1} ${y1} C${cx1} ${cy1}, ${cx2} ${cy2}, ${x2} ${y2 + 6}` : `M${x1} ${y1} C${cx1} ${cy1}, ${cx2} ${cy2}, ${x2 - 6} ${y2}`
    // The badge sits on the curve's middle (t = 0.5 of the cubic).
    const t = 0.5
    const bx = (1 - t) ** 3 * x1 + 3 * (1 - t) ** 2 * t * cx1 + 3 * (1 - t) * t ** 2 * cx2 + t ** 3 * x2
    const by = (1 - t) ** 3 * y1 + 3 * (1 - t) ** 2 * t * cy1 + 3 * (1 - t) * t ** 2 * cy2 + t ** 3 * y2
    edges.push({ n: i + 1, from: f.from, to: f.to, label: f.label, path, badge: { x: bx, y: by } })
  })
  const nodes = d.parts.map(p => ({ id: p.id, ...pos.get(p.id)!, name: short(p.name, 26), lines: wrapText(p.does, 30, 2) }))
  return { width, height, box: { w: W, h: H }, nodes, edges }
}

export type SequenceStepInput = { n: number; from: string; to: string; label: string; path?: string; line?: number }

/** A sequence card's body back into its trigger and steps (the board writes `n. A → B: label (path:line)`). */
export function parseSequence(body: string): { trigger: string; steps: SequenceStepInput[] } {
  const steps: SequenceStepInput[] = []
  let trigger = ''
  for (const line of body.split('\n')) {
    if (line.startsWith('Starts when: ')) trigger = line.slice(13)
    const m = /^(\d+)\. (.+?) → (.+?): (.*?)(?: \(([^()]+?):(\d+)\)| \(([^()]+), line not found\))?$/.exec(line)
    if (!m) continue
    steps.push({ n: Number(m[1]), from: m[2]!, to: m[3]!, label: m[4]!, path: m[5] ?? m[7], line: m[6] ? Number(m[6]) : undefined })
  }
  return { trigger, steps }
}

export type SequenceLayout = {
  width: number
  height: number
  actors: Array<{ name: string; label: string; x: number; box: { x: number; y: number; w: number; h: number } }>
  lifeline: { top: number; bottom: number }
  /** One per step: a straight arrow, or a loop back to the same lifeline. */
  steps: Array<SequenceStepInput & { y: number; x1: number; x2: number; self: boolean; text: string; textX: number }>
}

/** One lifeline per part in order of first appearance, one row per step. */
export function layoutSequence(steps: SequenceStepInput[]): SequenceLayout {
  const names: string[] = []
  for (const st of steps) for (const a of [st.from, st.to]) if (!names.includes(a)) names.push(a)
  const COL = 170
  const TOP = 56
  const ROW = 46
  const width = 40 + names.length * COL
  const height = TOP + steps.length * ROW + 30
  const x = (a: string) => 20 + names.indexOf(a) * COL + COL / 2
  return {
    width,
    height,
    actors: names.map(a => ({ name: a, label: short(a, 20), x: x(a), box: { x: x(a) - COL / 2 + 8, y: 8, w: COL - 16, h: 32 } })),
    lifeline: { top: 40, bottom: height - 10 },
    steps: steps.map((st, i) => {
      const x1 = x(st.from)
      const x2 = x(st.to)
      const self = x1 === x2
      return { ...st, y: TOP + i * ROW + 18, x1, x2, self, text: `${st.n}. ${short(st.label, 34)}`, textX: (x1 + x2) / 2 + (self ? 40 : 0) }
    })
  }
}

/** The change map's heat-map card: drawn from the area cards beside it, and not an area itself. */
export const HEAT_TITLE = 'Where it changed'
/** The heat map's drawing size; the card keeps this shape. */
export const HEAT_SHAPE = { w: 1000, h: 300 }

/** An area card's numbers, from the line the board writes: `12 files, +340 −20, 5 commits`. */
export function areaStats(body: string): { files: number; additions: number; deletions: number; commits: number } | null {
  const m = /^(\d+) files?, \+(\d+) −(\d+), (\d+) commits?$/m.exec(body)
  return m ? { files: Number(m[1]), additions: Number(m[2]), deletions: Number(m[3]), commits: Number(m[4]) } : null
}

export type Tile = { id: string; x: number; y: number; w: number; h: number }

/**
 * A squarified treemap: rectangles with areas proportional to `value`, kept as close to square as
 * the space allows, largest first. Zero and negative values get no tile.
 */
export function layoutTreemap(items: Array<{ id: string; value: number }>, width: number, height: number): Tile[] {
  const list = items.filter(i => i.value > 0).sort((a, b) => b.value - a.value)
  const total = list.reduce((n, i) => n + i.value, 0)
  if (!total || width <= 0 || height <= 0) return []
  const scale = (width * height) / total
  const out: Tile[] = []
  let rect = { x: 0, y: 0, w: width, h: height }
  let row: Array<{ id: string; area: number }> = []
  const worst = (r: typeof row, side: number) => {
    const s = r.reduce((n, i) => n + i.area, 0)
    const max = Math.max(...r.map(i => i.area))
    const min = Math.min(...r.map(i => i.area))
    return Math.max((side * side * max) / (s * s), (s * s) / (side * side * min))
  }
  const lay = (r: typeof row) => {
    const s = r.reduce((n, i) => n + i.area, 0)
    if (rect.w >= rect.h) {
      // A column on the left of the remaining space.
      const w = s / rect.h
      let y = rect.y
      for (const i of r) {
        const h = i.area / w
        out.push({ id: i.id, x: rect.x, y, w, h })
        y += h
      }
      rect = { x: rect.x + w, y: rect.y, w: rect.w - w, h: rect.h }
    } else {
      // A row along the top.
      const h = s / rect.w
      let x = rect.x
      for (const i of r) {
        const w = i.area / h
        out.push({ id: i.id, x, y: rect.y, w, h })
        x += w
      }
      rect = { x: rect.x, y: rect.y + h, w: rect.w, h: rect.h - h }
    }
  }
  for (const item of list.map(i => ({ id: i.id, area: i.value * scale }))) {
    const side = Math.min(rect.w, rect.h)
    if (row.length === 0 || worst([...row, item], side) <= worst(row, side)) row.push(item)
    else {
      lay(row)
      row = [item]
    }
  }
  if (row.length) lay(row)
  return out
}

/** System impact's graph card: drawn from the "Depends on it" cards beside it. */
export const IMPACT_TITLE = 'What depends on it'
const DEPENDS = 'Depends on it: '

/** A "Depends on it" card's numbers: how many places, how many by import, and which changed areas they reach. */
export function impactStats(title: string, body: string): { area: string; places: number; imports: number; into: Array<{ area: string; n: number }> } | null {
  if (!title.startsWith(DEPENDS)) return null
  const head = /^(\d+) places? here depends? on what the change touched(?: \((\d+) by importing a changed file\))?/m.exec(body)
  if (!head) return null
  const intoLine = /^Into: (.*)$/m.exec(body)?.[1] ?? ''
  const into = [...intoLine.matchAll(/([^,()]+?) \((\d+)\)/g)].map(m => ({ area: m[1]!.trim(), n: Number(m[2]) }))
  return { area: title.slice(DEPENDS.length), places: Number(head[1]), imports: Number(head[2] ?? 0), into }
}

export type ImpactLayout = {
  width: number
  height: number
  box: { w: number; h: number }
  /** Areas that depend on the change, on the left, most places first. */
  outside: Array<{ id: string; name: string; places: number; imports: number; x: number; y: number }>
  /** Changed areas they reach into, on the right. */
  inside: Array<{ name: string; n: number; x: number; y: number }>
  edges: Array<{ from: string; to: string; n: number; path: string; width: number }>
}

/** Dependents on the left, the changed areas they use on the right, edges as thick as the uses. */
export function layoutImpact(cards: Array<{ id: string; area: string; places: number; imports: number; into: Array<{ area: string; n: number }> }>): ImpactLayout {
  const W = 230
  const H = 54
  const GAP = 16
  const width = 900
  const outside = [...cards].sort((a, b) => b.places - a.places)
  const reach = new Map<string, number>()
  for (const c of cards) for (const i of c.into) reach.set(i.area, (reach.get(i.area) ?? 0) + i.n)
  const inside = [...reach].sort((a, b) => b[1] - a[1])
  const rows = Math.max(outside.length, inside.length, 1)
  const height = 30 + rows * (H + GAP)
  const top = (count: number, i: number) => 20 + ((rows - count) * (H + GAP)) / 2 + i * (H + GAP)
  const left = outside.map((c, i) => ({ id: c.id, name: c.area, places: c.places, imports: c.imports, x: 20, y: top(outside.length, i) }))
  const right = inside.map(([name, n], i) => ({ name, n, x: width - 20 - W, y: top(inside.length, i) }))
  const max = Math.max(1, ...cards.flatMap(c => c.into.map(i => i.n)))
  const edges: ImpactLayout['edges'] = []
  for (const c of left) {
    const card = cards.find(x => x.id === c.id)!
    for (const i of card.into) {
      const to = right.find(r => r.name === i.area)
      if (!to) continue
      const x1 = c.x + W
      const y1 = c.y + H / 2
      const x2 = to.x - 6
      const y2 = to.y + H / 2
      const mid = (x1 + x2) / 2
      edges.push({ from: c.id, to: to.name, n: i.n, path: `M${x1} ${y1} C${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`, width: 1.5 + (6 * i.n) / max })
    }
  }
  return { width, height, box: { w: W, h: H }, outside: left, inside: right, edges }
}

/** The timeline's strip card: drawn from the day (or week) cards beside it. */
export const TIMELINE_TITLE = 'How the work went'

export const LANES = [
  { key: 'sessions', label: 'Sessions' },
  { key: 'commits', label: 'Commits' },
  { key: 'prs', label: 'PRs' },
  { key: 'reviews', label: 'Review comments' },
  { key: 'failed', label: 'Failed checks' }
] as const
export type LaneKey = (typeof LANES)[number]['key']

/** A timeline card's counts, read back from the lines the board writes for each episode. */
export function episodeStats(body: string): Record<LaneKey, number> {
  const n = (re: RegExp) => Number(re.exec(body)?.[1] ?? 0)
  const prLines = body.split('\n').filter(l => /^(Merged|Opened|Closed) /.test(l)).length
  return {
    sessions: n(/^(\d+) sessions?\b/m),
    commits: n(/^(\d+) commits?:/m),
    prs: prLines + n(/^and (\d+) more PRs$/m),
    reviews: n(/^(\d+) review comments?$/m),
    failed: n(/^(\d+) failed checks?:/m)
  }
}

export type TimelineLayout = {
  width: number
  height: number
  lanes: Array<{ key: LaneKey; label: string; y: number }>
  columns: Array<{ id: string; label: string; x: number; dots: Array<{ key: LaneKey; n: number; r: number; y: number }> }>
}

/** One column per episode in order, one lane per kind of activity; a dot's area grows with its count. */
export function layoutTimeline(episodes: Array<{ id: string; label: string; stats: Record<LaneKey, number> }>): TimelineLayout {
  const LEFT = 150
  const COL = 120
  const LANE = 56
  const TOP = 40
  const lanes = LANES.filter(l => episodes.some(e => e.stats[l.key] > 0)).map((l, i) => ({ key: l.key, label: l.label, y: TOP + i * LANE + LANE / 2 }))
  const max = Math.max(1, ...episodes.flatMap(e => lanes.map(l => e.stats[l.key])))
  const columns = episodes.map((e, i) => ({
    id: e.id,
    label: e.label,
    x: LEFT + i * COL + COL / 2,
    dots: lanes.filter(l => e.stats[l.key] > 0).map(l => ({ key: l.key, n: e.stats[l.key], r: 7 + 17 * Math.sqrt(e.stats[l.key] / max), y: l.y }))
  }))
  return { width: LEFT + episodes.length * COL + 20, height: TOP + lanes.length * LANE + 10, lanes, columns }
}

// --- how the options compare -------------------------------------------------------------------

/** The Decisions section's lead card: one matrix per decision, drawn from the decision cards beside it. */
export const OPTIONS_TITLE = 'How the options compare'
export const RATINGS = ['good', 'ok', 'poor'] as const
export type Rating = (typeof RATINGS)[number]
export type OptionColumn = { name: string; chosen: boolean; inferred: boolean; cells: Array<{ rating?: Rating; note: string }> }
/** Options as columns, criteria as rows; `cells[i]` of an option is its standing on `criteria[i]`. */
export type OptionsMatrix = { criteria: string[]; options: OptionColumn[] }

const COMPARED = 'Compared on: '
const OPTION = '▸ '
/** One piece of a matrix line: no separators or line breaks inside it. */
const piece = (text: string) => text.replace(/\s*\|\s*/g, ' / ').replace(/\s+/g, ' ').trim()

/** The lines a decision card carries for its matrix: `Compared on: A | B`, then `▸ Name (chosen): good, note | ok`. */
export function optionsLines(m: OptionsMatrix): string[] {
  if (m.criteria.length < 2 || m.options.length < 2) return []
  return [
    COMPARED + m.criteria.map(piece).join(' | '),
    ...m.options.map(o => {
      const flags = [o.chosen ? 'chosen' : '', o.inferred ? 'inferred' : ''].filter(Boolean).join('; ')
      const name = piece(o.name).replace(/^▸\s*/, '').replace(/:\s/g, ' - ').replace(/\(/g, '[').replace(/\)/g, ']')
      const cells = m.criteria.map((_, i) => {
        const c = o.cells[i]
        const note = piece(c?.note ?? '')
        return c?.rating ? `${c.rating}${note ? `, ${note}` : ''}` : note ? `?, ${note}` : '?'
      })
      return `${OPTION}${name}${flags ? ` (${flags})` : ''}: ${cells.join(' | ')}`
    })
  ]
}

/** A decision card's matrix read back from its body, or null when it has none (or an edit broke it). */
export function parseOptions(body: string): OptionsMatrix | null {
  const lines = body.split('\n')
  const head = lines.find(l => l.startsWith(COMPARED))
  if (!head) return null
  const criteria = head.slice(COMPARED.length).split(' | ').map(s => s.trim()).filter(Boolean)
  const options: OptionColumn[] = []
  for (const line of lines) {
    const m = /^▸ (.+?)(?: \(([a-z; ]+)\))?: (.*)$/.exec(line)
    if (!m) continue
    const flags = (m[2] ?? '').split(';').map(s => s.trim())
    const cells = m[3]!.split(' | ').map(cell => {
      const r = /^(good|ok|poor|\?)(?:,\s*(.*))?$/i.exec(cell.trim())
      if (!r) return { note: cell.trim() }
      const rating = r[1]!.toLowerCase()
      const note = (r[2] ?? '').trim()
      return rating === '?' ? { note } : { rating: rating as Rating, note }
    })
    options.push({ name: m[1]!.trim(), chosen: flags.includes('chosen'), inferred: flags.includes('inferred'), cells: criteria.map((_, i) => cells[i] ?? { note: '' }) })
  }
  return criteria.length >= 2 && options.length >= 2 ? { criteria, options } : null
}

export type OptionsBlock = {
  id: string
  title: string
  redFlag: boolean
  y: number
  height: number
  /** The chosen option's column, outlined from its header to the last row. */
  chosen?: { x: number; y: number; w: number; h: number }
  header: Array<{ x: number; y: number; w: number; h: number; lines: string[]; name: string; chosen: boolean; inferred: boolean }>
  rows: Array<{ y: number; h: number; label: string[]; criterion: string; cells: Array<{ x: number; w: number; rating?: Rating; note: string; text: string; option: string }> }>
}
export type OptionsLayout = { width: number; height: number; label: number; blocks: OptionsBlock[] }

/** One compact matrix per decision, stacked: a title line, option headers, then a row per criterion. */
export function layoutOptions(decisions: Array<{ id: string; title: string; matrix: OptionsMatrix; redFlag: boolean }>): OptionsLayout {
  const LABEL = 170
  const COL = 150
  const TITLE = 30
  const HEAD = 44
  const ROW = 38
  const GAP = 26
  const cols = Math.max(2, ...decisions.map(d => d.matrix.options.length))
  const width = 20 + LABEL + cols * COL + 20
  let y = 12
  const blocks = decisions.map(d => {
    const top = y
    const headY = top + TITLE
    const header = d.matrix.options.map((o, i) => ({ x: 20 + LABEL + i * COL, y: headY, w: COL, h: HEAD, lines: wrapText(o.name, 19, 2), name: o.name, chosen: o.chosen, inferred: o.inferred }))
    const rows = d.matrix.criteria.map((c, r) => ({
      y: headY + HEAD + r * ROW,
      h: ROW,
      label: wrapText(c, 24, 2),
      criterion: c,
      cells: d.matrix.options.map((o, i) => {
        const cell = o.cells[r] ?? { note: '' }
        return { x: 20 + LABEL + i * COL, w: COL, rating: cell.rating, note: cell.note, text: short(cell.rating ? `${cell.rating}${cell.note ? ` · ${cell.note}` : ''}` : cell.note || 'not assessed', 22), option: o.name }
      })
    }))
    const height = TITLE + HEAD + rows.length * ROW
    const i = d.matrix.options.findIndex(o => o.chosen)
    y += height + GAP
    return { id: d.id, title: short(d.title, 80), redFlag: d.redFlag, y: top, height, chosen: i >= 0 ? { x: 20 + LABEL + i * COL, y: headY, w: COL, h: HEAD + rows.length * ROW } : undefined, header, rows }
  })
  return { width, height: Math.max(60, y - GAP + 12), label: LABEL, blocks }
}

// --- risk matrix -------------------------------------------------------------------------------

/** The risks section's lead card: a likelihood × impact grid, drawn from the risk cards beside it. */
export const RISK_TITLE = 'Risk matrix'
export const LEVELS = ['low', 'medium', 'high'] as const
export type Level = (typeof LEVELS)[number]
export type RiskKind = 'risk' | 'loose_end' | 'follow_up'

/** The lines a risk card carries for the grid. */
export function riskLines(likelihood?: Level, impact?: Level): string[] {
  return [likelihood ? `Likelihood: ${likelihood}` : '', impact ? `Impact: ${impact}` : ''].filter(Boolean)
}

/** A risk card's likelihood and impact, read back from its body. */
export function riskLevels(body: string): { likelihood?: Level; impact?: Level } {
  const level = (label: string) => {
    const v = new RegExp(`^${label}: (low|medium|high)\\s*$`, 'im').exec(body)?.[1]?.toLowerCase()
    return v as Level | undefined
  }
  return { likelihood: level('Likelihood'), impact: level('Impact') }
}

export type RiskLayout = {
  width: number
  height: number
  /** Nine cells; `heat` 0 (low × low) to 4 (high × high). */
  cells: Array<{ likelihood: Level; impact: Level; x: number; y: number; w: number; h: number; heat: number }>
  xTicks: Array<{ label: string; x: number; y: number }>
  yTicks: Array<{ label: string; x: number; y: number }>
  xTitle: { x: number; y: number }
  yTitle: { x: number; y: number }
  /** `n` is the risk's place in the input (1-based), so a list beside the grid can share the numbers. */
  dots: Array<{ id: string; n: number; kind: RiskKind; title: string; label: string; x: number; y: number }>
  /** Cells holding more dots than fit: how many more. */
  more: Array<{ x: number; y: number; text: string }>
  /** Risks without both a likelihood and an impact: not placed. */
  unrated: number
}

/** Likelihood left to right, impact bottom to top; each risk a labelled dot in its cell, listed down the cell. */
export function layoutRiskMatrix(risks: Array<{ id: string; title: string; kind: RiskKind; likelihood?: Level; impact?: Level }>): RiskLayout {
  const LEFT = 110
  const TOP = 16
  const W = 230
  const H = 120
  const FIT = 4
  const width = LEFT + 3 * W + 16
  const height = TOP + 3 * H + 56
  const at = (l: Level, i: Level) => ({ x: LEFT + LEVELS.indexOf(l) * W, y: TOP + (2 - LEVELS.indexOf(i)) * H })
  const cells = LEVELS.flatMap(i => LEVELS.map(l => ({ likelihood: l, impact: i, ...at(l, i), w: W, h: H, heat: LEVELS.indexOf(l) + LEVELS.indexOf(i) })))
  const dots: RiskLayout['dots'] = []
  const more: RiskLayout['more'] = []
  const count = new Map<string, number>()
  risks.forEach((r, n) => {
    if (!r.likelihood || !r.impact) return
    const key = `${r.likelihood}/${r.impact}`
    const k = count.get(key) ?? 0
    count.set(key, k + 1)
    if (k >= FIT) return
    const c = at(r.likelihood, r.impact)
    dots.push({ id: r.id, n: n + 1, kind: r.kind, title: r.title, label: short(r.title, 26), x: c.x + 22, y: c.y + 22 + k * 24 })
  })
  for (const [key, n] of count) {
    if (n <= FIT) continue
    const [l, i] = key.split('/') as [Level, Level]
    const c = at(l, i)
    // The last fitted row makes way for the count.
    const last = dots.filter(d => d.x === c.x + 22 && d.y === c.y + 22 + (FIT - 1) * 24)
    for (const d of last) dots.splice(dots.indexOf(d), 1)
    more.push({ x: c.x + 14, y: c.y + 22 + (FIT - 1) * 24 + 4, text: `+${n - FIT + 1} more` })
  }
  return {
    width,
    height,
    cells,
    xTicks: LEVELS.map((l, i) => ({ label: l, x: LEFT + i * W + W / 2, y: TOP + 3 * H + 20 })),
    yTicks: LEVELS.map((l, i) => ({ label: l, x: LEFT - 12, y: TOP + (2 - i) * H + H / 2 + 4 })),
    xTitle: { x: LEFT + (3 * W) / 2, y: TOP + 3 * H + 44 },
    yTitle: { x: 12, y: TOP + 14 },
    dots,
    more,
    unrated: risks.filter(r => !r.likelihood || !r.impact).length
  }
}

// --- lifecycles (state diagrams) ----------------------------------------------------------------

export type TransitionInput = { from: string; to: string; trigger: string; guard?: string; path?: string; line?: number }
export type LifecycleInput = { states: string[]; initial?: string; finals: string[]; transitions: TransitionInput[] }

/** A transition as a lifecycle card writes it: `from → to: trigger [if guard] (path:line)`. */
export function transitionLine(t: TransitionInput & { anchored?: boolean }): string {
  return `${t.from} → ${t.to}: ${t.trigger}${t.guard ? ` [if ${t.guard}]` : ''}${t.anchored && t.path && t.line ? ` (${t.path}:${t.line})` : t.path ? ` (${t.path}, line not found)` : ''}`
}

/** A lifecycle card's body back into its states and transitions (the lines `transitionLine` and the build write). */
export function parseLifecycle(body: string): LifecycleInput {
  const states: string[] = []
  const add = (s: string) => {
    const n = s.trim()
    if (n && !states.includes(n)) states.push(n)
  }
  const list = (s: string) => s.split(',').map(x => x.trim()).filter(Boolean)
  let initial: string | undefined
  let finals: string[] = []
  const transitions: TransitionInput[] = []
  for (const line of body.split('\n')) {
    if (line.startsWith('States: ')) list(line.slice(8)).forEach(add)
    else if (line.startsWith('Starts in: ')) initial = line.slice(11).trim() || undefined
    else if (line.startsWith('Ends in: ')) finals = list(line.slice(9))
    else {
      const m = /^(.+?) → (.+?): (.+?)(?: \[if (.+?)\])?(?: \(([^()]+?):(\d+)\)| \(([^()]+), line not found\))?$/.exec(line)
      if (!m) continue
      transitions.push({ from: m[1]!, to: m[2]!, trigger: m[3]!, guard: m[4], path: m[5] ?? m[7], line: m[6] ? Number(m[6]) : undefined })
    }
  }
  for (const t of transitions) (add(t.from), add(t.to))
  return { states, initial: initial && states.includes(initial) ? initial : undefined, finals: finals.filter(f => states.includes(f)), transitions }
}

type Curve = [number, number, number, number, number, number, number, number]
const bez = (c: Curve, t: number): [number, number] => {
  const [x1, y1, cx1, cy1, cx2, cy2, x2, y2] = c
  const u = 1 - t
  return [u ** 3 * x1 + 3 * u ** 2 * t * cx1 + 3 * u * t ** 2 * cx2 + t ** 3 * x2, u ** 3 * y1 + 3 * u ** 2 * t * cy1 + 3 * u * t ** 2 * cy2 + t ** 3 * y2]
}
/** The most self loops any one state has (they stack above it). */
const selfsOn = (ts: TransitionInput[]) => Math.max(0, ...[...ts.filter(t => t.from === t.to).reduce((m, t) => m.set(t.from, (m.get(t.from) ?? 0) + 1), new Map<string, number>()).values()])
const curvePath = (c: Curve, dx: number, dy: number) => `M${c[0] + dx} ${c[1] + dy} C${c[2] + dx} ${c[3] + dy}, ${c[4] + dx} ${c[5] + dy}, ${c[6] + dx} ${c[7] + dy}`
/** Rough width of a label at the diagrams' 12px font. */
const labelWidth = (text: string) => text.length * 6.6

export type StateLayout = {
  width: number
  height: number
  box: { w: number; h: number }
  /** One per state; `final` ones draw a double border. */
  nodes: Array<{ name: string; label: string; x: number; y: number; initial: boolean; final: boolean }>
  /** The initial mark: a dot, and the arrow from it into the first state. */
  start: { x: number; y: number; path: string } | null
  /** One per transition, in order; `kind` says how it is routed, `d` is the curve (`path` stays the file). */
  edges: Array<TransitionInput & { n: number; kind: 'forward' | 'back' | 'side' | 'self'; d: string; text: string; label: { x: number; y: number } }>
}

/**
 * States in columns by distance from the initial state (breadth first, so a cycle can't push a state
 * further right); transitions forward as curves between columns, back along the bottom, between
 * states of one column round the side, and to the same state as a loop on top. States with no
 * transitions get a column of their own at the end.
 */
export function layoutStates(d: LifecycleInput): StateLayout {
  const W = 150
  const H = 44
  const GX = 190
  const GY = 64
  const names = d.states.length ? d.states : [...new Set(d.transitions.flatMap(t => [t.from, t.to]))]
  const linked = new Set(d.transitions.flatMap(t => (t.from === t.to ? [t.from] : [t.from, t.to])))
  const rank = new Map<string, number>()
  const bfs = (root: string) => {
    rank.set(root, 0)
    const queue = [root]
    while (queue.length) {
      const at = queue.shift()!
      for (const t of d.transitions) if (t.from === at && !rank.has(t.to)) (rank.set(t.to, rank.get(at)! + 1), queue.push(t.to))
    }
  }
  const first = d.initial && names.includes(d.initial) ? d.initial : names.find(n => linked.has(n))
  if (first) bfs(first)
  // Other states only reached from outside (or from each other), in order: each starts a new walk.
  for (const n of names) if (linked.has(n) && !rank.has(n)) bfs(n)
  const lone = names.filter(n => !rank.has(n))
  const last = Math.max(-1, ...rank.values())
  for (const n of lone) rank.set(n, last + 1)
  const columns: string[][] = []
  for (const n of names) (columns[rank.get(n)!] ??= []).push(n)
  const cols = Array.from(columns, c => c ?? []).filter(c => c.length)
  const tallest = Math.max(1, ...cols.map(c => c.length))
  const pos = new Map<string, { x: number; y: number; col: number }>()
  cols.forEach((col, c) => {
    const offset = ((tallest - col.length) * (H + GY)) / 2
    col.forEach((n, r) => pos.set(n, { x: c * (W + GX), y: offset + r * (H + GY), col: c }))
  })
  const bottom = Math.max(0, ...[...pos.values()].map(p => p.y + H))

  const edges: Array<TransitionInput & { n: number; kind: StateLayout['edges'][number]['kind']; curve: Curve; text: string; label: { x: number; y: number } }> = []
  const seen = new Map<string, number>()
  let backs = 0
  let aboves = 0
  const selfs = new Map<string, number>()
  d.transitions.forEach((t, i) => {
    const a = pos.get(t.from)
    const b = pos.get(t.to)
    if (!a || !b) return
    const text = short(`${t.trigger}${t.guard ? ` [${t.guard}]` : ''}`, 30)
    const pair = `${t.from}\u0000${t.to}`
    const k = seen.get(pair) ?? 0
    seen.set(pair, k + 1)
    let curve: Curve
    let kind: StateLayout['edges'][number]['kind']
    let label: { x: number; y: number }
    if (t.from === t.to) {
      kind = 'self'
      const s = selfs.get(t.from) ?? 0
      selfs.set(t.from, s + 1)
      const lift = 44 + s * 22
      curve = [a.x + W * 0.32, a.y, a.x + W * 0.18, a.y - lift, a.x + W * 0.82, a.y - lift, a.x + W * 0.68, a.y - 4]
      label = { x: a.x + W / 2, y: a.y - lift * 0.75 - 4 }
    } else if (b.col > a.col) {
      kind = 'forward'
      // A pair drawn both ways, or twice, fans out so the curves and labels don't sit on each other.
      const spread = (k - 0) * 12 + (seen.has(`${t.to}\u0000${t.from}`) ? -6 : 0)
      const y1 = a.y + H / 2 + spread
      const y2 = b.y + H / 2 + spread
      const x1 = a.x + W
      const x2 = b.x - 4
      curve = [x1, y1, x1 + GX / 2, y1, x2 - GX / 2, y2, x2, y2]
      const [mx, my] = bez(curve, 0.5)
      label = { x: mx, y: my - 7 - k * 2 }
    } else if (b.col < a.col) {
      kind = 'back'
      // Back along a channel under every state (or over them, when both ends are the top of their
      // column and not the bottom), each one a little further out than the last. An end leaves or
      // enters through the side facing the channel, or past the box's corner when a state is in the way.
      const isTop = (p: { x: number; y: number }) => p.y === Math.min(...[...pos.values()].filter(q => q.x === p.x).map(q => q.y))
      const isBottom = (p: { x: number; y: number }) => p.y === Math.max(...[...pos.values()].filter(q => q.x === p.x).map(q => q.y))
      const over = isTop(a) && isTop(b) && !(isBottom(a) && isBottom(b))
      if (over) {
        const loopRoom = selfsOn(d.transitions) ? 44 + 22 * (selfsOn(d.transitions) - 1) + 16 : 0
        const depth = Math.min(...[...pos.values()].map(p => p.y)) - loopRoom - 34 - aboves * 26
        aboves += 1
        const x1 = a.x + 18
        const x2 = b.x + W - 18
        curve = [x1, a.y, x1, depth, x2, depth, x2, b.y - 4]
        const [mx, my] = bez(curve, 0.5)
        label = { x: mx, y: my - 6 }
      } else {
        const depth = bottom + 34 + backs * 26
        backs += 1
        const [x1, y1, c1] = isBottom(a) ? [a.x + W / 2 - 10, a.y + H, a.x + W / 2 - 10] : [a.x + W, a.y + H - 10, a.x + W + 30]
        const [x2, y2, c2] = isBottom(b) ? [b.x + W / 2 + 10, b.y + H + 4, b.x + W / 2 + 10] : [b.x - 4, b.y + H - 10, b.x - 34]
        curve = [x1, y1, c1, depth, c2, depth, x2, y2]
        const [mx, my] = bez(curve, 0.5)
        label = { x: mx, y: my + 15 }
      }
    } else {
      kind = 'side'
      // Same column: down the right side, up the left, so a pair both ways stays apart.
      const down = b.y > a.y
      const out = 54 + k * 16
      const x = down ? a.x + W : a.x
      const sign = down ? 1 : -1
      curve = [x, a.y + H / 2, x + sign * out, a.y + H / 2, x + sign * out, b.y + H / 2, x + sign * 4, b.y + H / 2]
      const [mx, my] = bez(curve, 0.5)
      label = { x: mx + sign * (labelWidth(text) / 2 + 6), y: my + 4 }
    }
    edges.push({ ...t, n: i + 1, kind, curve, text, label })
  })

  // Fit everything (loops above, back edges below, side arcs and labels past the edges) with a margin.
  const xs: number[] = [0, W]
  const ys: number[] = [0, bottom]
  for (const p of pos.values()) (xs.push(p.x, p.x + W), ys.push(p.y, p.y + H))
  for (const e of edges) {
    // A cubic lies inside its control points, so they bound the curve.
    for (let i = 0; i < 8; i += 2) (xs.push(e.curve[i]!), ys.push(e.curve[i + 1]!))
    xs.push(e.label.x - labelWidth(e.text) / 2, e.label.x + labelWidth(e.text) / 2)
    ys.push(e.label.y - 12, e.label.y + 4)
  }
  const start = first && d.initial === first ? pos.get(first)! : null
  if (start) xs.push(start.x - 52)
  const M = 20
  const dx = M - Math.min(...xs)
  const dy = M - Math.min(...ys)
  const finals = new Set(d.finals)
  return {
    width: Math.ceil(Math.max(...xs) - Math.min(...xs) + 2 * M),
    height: Math.ceil(Math.max(...ys) - Math.min(...ys) + 2 * M),
    box: { w: W, h: H },
    nodes: names.map(n => ({ name: n, label: short(n, 20), x: pos.get(n)!.x + dx, y: pos.get(n)!.y + dy, initial: n === d.initial, final: finals.has(n) })),
    start: start ? { x: start.x - 44 + dx, y: start.y + H / 2 + dy, path: `M${start.x - 37 + dx} ${start.y + H / 2 + dy} H${start.x - 4 + dx}` } : null,
    edges: edges.map(({ curve, label, ...e }) => ({ ...e, d: curvePath(curve, dx, dy), label: { x: label.x + dx, y: label.y + dy } }))
  }
}

// --- the data model (entities and relations) --------------------------------------------------

/** The data structures section's lead card: drawn from the data structure cards beside it. */
export const DATA_MODEL_TITLE = 'Data model'

export type FieldInput = { name: string; type: string; note?: string }
export type RelationInput = { to: string; cardinality: string; label?: string }

/** A data structure card's fields and relations, from the lines the build writes (`- id: uuid · key`, `- 1–n → Contribution · has`). */
export function parseDataModel(body: string): { fields: FieldInput[]; relations: RelationInput[] } {
  const fields: FieldInput[] = []
  const relations: RelationInput[] = []
  let block: 'fields' | 'relations' | null = null
  for (const line of body.split('\n')) {
    if (line === 'Fields:') block = 'fields'
    else if (line === 'Relations:') block = 'relations'
    else if (!line.startsWith('- ')) block = null
    else if (block === 'fields') {
      const m = /^- (.+?): (.+?)(?: · (.+))?$/.exec(line)
      if (m) fields.push({ name: m[1]!, type: m[2]!, note: m[3] })
    } else if (block === 'relations') {
      const m = /^- (\S*) ?→ (.+?)(?: · (.+))?$/.exec(line)
      if (m) relations.push({ cardinality: m[1]!, to: m[2]!, label: m[3] })
    }
  }
  return { fields, relations }
}

/** A cardinality's two ends (`1–n` → `1`, `n`), or null when it isn't written as two ends. */
export function cardinalityEnds(c: string): [string, string] | null {
  const parts = c.split(/\s*(?:–|—|-|:|\bto\b)\s*/).filter(Boolean)
  return parts.length === 2 ? [parts[0]!, parts[1]!] : null
}

export type EntityInput = { id: string; name: string; fields: FieldInput[]; relations: Array<RelationInput & { to: string }>; note?: string }
export type EntityLayout = {
  width: number
  height: number
  entities: Array<{ id: string; name: string; x: number; y: number; w: number; h: number; rows: Array<{ name: string; type: string; note?: string }>; more: number; note?: string }>
  /** One per relation: the line, a cardinality at each end (or one in the middle), and its label. */
  edges: Array<{ from: string; to: string; path: string; ends: Array<{ x: number; y: number; text: string; anchor: 'start' | 'end' | 'middle' }>; label?: { x: number; y: number; text: string } }>
}

/**
 * Entities in columns, related ones next to each other (breadth first over the relations from the
 * most connected); each box lists its fields. Relations run side to side between columns, round
 * the right side within one, and loop on the right for an entity that points at itself.
 */
export function layoutEntities(list: EntityInput[]): EntityLayout {
  const W = 230
  const HEAD = 32
  const ROW = 20
  const MAX = 8
  const GX = 130
  const GY = 40
  const byId = new Map(list.map(e => [e.id, e]))
  const links = list.flatMap(e => e.relations.filter(r => byId.has(r.to)).map(r => ({ from: e.id, ...r })))
  const degree = (id: string) => links.filter(l => l.from === id || l.to === id).length
  const rank = new Map<string, number>()
  const order = [...list].sort((a, b) => degree(b.id) - degree(a.id))
  for (const root of order) {
    if (rank.has(root.id) || degree(root.id) === 0) continue
    rank.set(root.id, 0)
    const queue = [root.id]
    while (queue.length) {
      const at = queue.shift()!
      for (const l of links) {
        const other = l.from === at ? l.to : l.to === at ? l.from : null
        if (other && !rank.has(other)) (rank.set(other, rank.get(at)! + 1), queue.push(other))
      }
    }
  }
  const columns: string[][] = []
  for (const e of list) if (rank.has(e.id)) (columns[rank.get(e.id)!] ??= []).push(e.id)
  const cols = Array.from(columns, c => c ?? [])
  if (!cols.length) cols.push([])
  // Entities with no relations fill the shortest columns, so the picture stays wide rather than tall.
  for (const e of list) if (!rank.has(e.id)) {
    const target = cols.length < 3 && cols.every(c => c.length) ? (cols.push([]), cols.length - 1) : cols.reduce((best, c, i) => (c.length < cols[best]!.length ? i : best), 0)
    cols[target]!.push(e.id)
  }
  const sized = new Map(
    list.map(e => {
      const rows = e.fields.slice(0, MAX)
      const more = Math.max(0, e.fields.length - MAX)
      const lines = rows.length + (more ? 1 : 0) || 1
      return [e.id, { rows, more, h: HEAD + lines * ROW + 10 }]
    })
  )
  const colH = cols.map(c => c.reduce((n, id) => n + sized.get(id)!.h, 0) + Math.max(0, c.length - 1) * GY)
  const tallest = Math.max(...colH)
  const pos = new Map<string, { x: number; y: number; h: number; col: number }>()
  cols.forEach((col, c) => {
    let y = (tallest - colH[c]!) / 2
    for (const id of col) {
      pos.set(id, { x: c * (W + GX), y, h: sized.get(id)!.h, col: c })
      y += sized.get(id)!.h + GY
    }
  })

  const raw: Array<{ from: string; to: string; curve: Curve; ends: EntityLayout['edges'][number]['ends']; label?: { x: number; y: number; text: string } }> = []
  const loops = new Map<string, number>()
  for (const l of links) {
    const a = pos.get(l.from)!
    const b = pos.get(l.to)!
    const two = cardinalityEnds(l.cardinality)
    const mid = (c: Curve) => bez(c, 0.5)
    let curve: Curve
    let ends: EntityLayout['edges'][number]['ends'] = []
    if (l.from === l.to) {
      const k = loops.get(l.from) ?? 0
      loops.set(l.from, k + 1)
      // A loop off the top, at the right, clear of the lines that leave from the side.
      const lift = 40 + k * 16
      const x1 = a.x + W - 80
      const x2 = a.x + W - 24
      curve = [x1, a.y, x1, a.y - lift, x2, a.y - lift, x2, a.y]
      if (two) ends = [{ x: x1 - 5, y: a.y - 6, text: two[0], anchor: 'end' }, { x: x2 + 5, y: a.y - 6, text: two[1], anchor: 'start' }]
    } else if (a.col !== b.col) {
      const right = b.col > a.col
      const y1 = a.y + Math.min(a.h / 2, HEAD + 14)
      const y2 = b.y + Math.min(b.h / 2, HEAD + 14)
      const x1 = right ? a.x + W : a.x
      const x2 = right ? b.x : b.x + W
      const s = right ? 1 : -1
      curve = [x1, y1, x1 + (s * GX) / 2, y1, x2 - (s * GX) / 2, y2, x2, y2]
      if (two) ends = [{ x: x1 + s * 6, y: y1 - 6, text: two[0], anchor: right ? 'start' : 'end' }, { x: x2 - s * 6, y: y2 - 6, text: two[1], anchor: right ? 'end' : 'start' }]
    } else {
      const y1 = a.y + Math.min(a.h / 2, HEAD + 14)
      const y2 = b.y + Math.min(b.h / 2, HEAD + 14)
      curve = [a.x + W, y1, a.x + W + 60, y1, a.x + W + 60, y2, a.x + W, y2]
      if (two) ends = [{ x: a.x + W + 6, y: y1 - 6, text: two[0], anchor: 'start' }, { x: a.x + W + 6, y: y2 - 6, text: two[1], anchor: 'start' }]
    }
    const [mx, my] = mid(curve)
    const text = [two ? '' : l.cardinality, l.label ?? ''].filter(Boolean).join(' · ')
    raw.push({ from: l.from, to: l.to, curve, ends, label: text ? { x: mx, y: my - (l.from === l.to ? 4 : 6), text: short(text, 26) } : undefined })
  }

  const xs = [0, W]
  const ys = [0, tallest]
  for (const p of pos.values()) (xs.push(p.x, p.x + W), ys.push(p.y, p.y + p.h))
  for (const e of raw) {
    // A cubic lies inside its control points, so they bound the curve.
    for (let i = 0; i < 8; i += 2) (xs.push(e.curve[i]!), ys.push(e.curve[i + 1]!))
    if (e.label) (xs.push(e.label.x - labelWidth(e.label.text) / 2, e.label.x + labelWidth(e.label.text) / 2), ys.push(e.label.y - 12))
    for (const end of e.ends) xs.push(end.x + (end.anchor === 'start' ? 1 : -1) * labelWidth(end.text))
  }
  const M = 20
  const dx = M - Math.min(...xs)
  const dy = M - Math.min(...ys)
  return {
    width: Math.ceil(Math.max(...xs) - Math.min(...xs) + 2 * M),
    height: Math.ceil(Math.max(...ys) - Math.min(...ys) + 2 * M),
    entities: list.map(e => {
      const p = pos.get(e.id)!
      const s = sized.get(e.id)!
      return { id: e.id, name: short(e.name, 28), x: p.x + dx, y: p.y + dy, w: W, h: p.h, rows: s.rows.map(f => ({ name: short(f.name, 18), type: short(f.type, 14), note: f.note ? short(f.note, 10) : undefined })), more: s.more, note: e.note ? short(e.note, 32) : undefined }
    }),
    edges: raw.map(e => ({ from: e.from, to: e.to, path: curvePath(e.curve, dx, dy), ends: e.ends.map(x => ({ ...x, x: x.x + dx, y: x.y + dy })), label: e.label ? { ...e.label, x: e.label.x + dx, y: e.label.y + dy } : undefined }))
  }
}

// --- diagram cards a person makes ---------------------------------------------------------------
//
// The diagrams above are drawn from a lead card and the cards beside it. A person adding a diagram
// to any board writes one card whose body holds the whole drawing; these read such a body back
// into the same inputs, so the same layouts draw it. Arrows may be typed `->` or `→`; list lines may
// start with `-`, `*` or a number. A line that can't be read is skipped and reported, so a half-typed
// edit still draws what it can; a body with nothing to draw reads as null.

/** What a diagram card's body reads as: what to draw, and the lines that could not be read. */
export type Parsed<T> = { value: T; skipped: string[] }

const ARROW_RE = /\s*(?:->|→)\s*/
/** A list line's text without its bullet or number. */
const unbullet = (line: string) => line.trim().replace(/^(?:[-*•▸]|\d+[.)])\s+/, '').trim()
const lines = (body: string) => body.split('\n').map(l => l.trim()).filter(Boolean)
/** `A -> B: rest` as its three pieces, or null when the line has no arrow between two names. */
function arrowLine(line: string): { from: string; to: string; rest: string } | null {
  const m = /^(.+?)\s*(?:->|→)\s*(.+?)(?:\s*:\s*(.*))?$/.exec(unbullet(line))
  if (!m || !m[1]!.trim() || !m[2]!.trim() || ARROW_RE.test(m[2]!)) return null
  return { from: m[1]!.trim(), to: m[2]!.trim(), rest: (m[3] ?? '').trim() }
}

/** A flow card: parts as `Name: what it does`, flows as `A -> B: what moves`. Names in a flow need no line of their own. */
export function parseFlowCard(body: string): Parsed<FlowInput> | null {
  const parts: FlowInput['parts'] = []
  const flows: FlowInput['flows'] = []
  const skipped: string[] = []
  const part = (name: string, does = '') => {
    const found = parts.find(p => p.id === name.toLowerCase())
    if (found) found.does ||= does
    else parts.push({ id: name.toLowerCase(), name, does })
    return name.toLowerCase()
  }
  for (const line of lines(body)) {
    if (/^(parts|flows):$/i.test(line)) continue
    if (ARROW_RE.test(line)) {
      const a = arrowLine(line)
      if (a) flows.push({ from: part(a.from), to: part(a.to), label: a.rest })
      else skipped.push(line)
      continue
    }
    const m = /^(.+?)(?:\s*:\s*(.*))?$/.exec(unbullet(line))
    if (m?.[1]) part(m[1].trim(), (m[2] ?? '').trim())
    else skipped.push(line)
  }
  return flows.length ? { value: { parts, flows }, skipped } : null
}

/** A sequence card: an optional `Starts when: …`, then a step per line as `A -> B: what happens`. */
export function parseSequenceCard(body: string): Parsed<{ trigger: string; steps: SequenceStepInput[] }> | null {
  let trigger = ''
  const steps: SequenceStepInput[] = []
  const skipped: string[] = []
  for (const line of lines(body)) {
    if (/^starts when:/i.test(line)) trigger = line.slice(12).trim()
    else {
      const a = arrowLine(line)
      if (a) steps.push({ n: steps.length + 1, from: a.from, to: a.to, label: a.rest })
      else skipped.push(line)
    }
  }
  return steps.length ? { value: { trigger, steps }, skipped } : null
}

/** A lifecycle card: optional `States:`, `Starts in:`, `Ends in:`, then `A -> B: trigger [if guard]` per line. */
export function parseLifecycleCard(body: string): Parsed<LifecycleInput> | null {
  const states: string[] = []
  const add = (s: string) => {
    if (s && !states.includes(s)) states.push(s)
  }
  const list = (s: string) => s.split(',').map(x => x.trim()).filter(Boolean)
  let initial: string | undefined
  let finals: string[] = []
  const transitions: TransitionInput[] = []
  const skipped: string[] = []
  for (const line of lines(body)) {
    const head = /^(states|starts in|ends in):\s*(.*)$/i.exec(line)
    if (head) {
      const key = head[1]!.toLowerCase()
      if (key === 'states') list(head[2]!).forEach(add)
      else if (key === 'starts in') initial = head[2]!.trim() || undefined
      else finals = list(head[2]!)
      continue
    }
    const a = arrowLine(line)
    if (!a) {
      skipped.push(line)
      continue
    }
    const g = /^(.*?)\s*\[if (.+?)\]$/.exec(a.rest)
    transitions.push({ from: a.from, to: a.to, trigger: (g ? g[1]! : a.rest).trim(), guard: g?.[2]?.trim() })
  }
  if (!transitions.length) return null
  for (const t of transitions) (add(t.from), add(t.to))
  return { value: { states, initial: initial && states.includes(initial) ? initial : undefined, finals: finals.filter(f => states.includes(f)), transitions }, skipped }
}

/** An options card: `Compared on: A | B`, then an option per line as `- Name (chosen): good | ok, note | poor`. */
export function parseOptionsCard(body: string): Parsed<OptionsMatrix> | null {
  const skipped: string[] = []
  const read: string[] = []
  for (const line of lines(body)) {
    if (line.toLowerCase().startsWith('compared on:')) read.push(COMPARED + line.slice(12).trim())
    else if (/^(?:[-*•▸]|\d+[.)])\s+.+?:/.test(line)) read.push(OPTION + unbullet(line))
    else skipped.push(line)
  }
  const matrix = parseOptions(read.join('\n'))
  return matrix ? { value: matrix, skipped } : null
}

/** A data model card: an entity name per line, then its `- field: type` and `- 1-n -> Other: label` lines. */
export function parseDataModelCard(body: string): Parsed<EntityInput[]> | null {
  const entities: EntityInput[] = []
  const skipped: string[] = []
  const find = (name: string) => entities.find(e => e.name.toLowerCase() === name.toLowerCase())
  const entity = (name: string) => find(name) ?? (entities.push({ id: `e${entities.length + 1}`, name, fields: [], relations: [] }), entities.at(-1)!)
  const pending: Array<{ from: EntityInput; to: string; cardinality: string; label?: string }> = []
  let current: EntityInput | null = null
  for (const line of lines(body)) {
    const listed = /^(?:[-*•]|\d+[.)])\s+/.test(line)
    if (!listed) {
      current = entity(line.replace(/:$/, '').trim())
      continue
    }
    const text = unbullet(line)
    const rel = /^(\S*?)\s*(?:->|→)\s*(.+?)(?:\s*[:·]\s*(.+))?$/.exec(text)
    const field = /^(.+?):\s*(.+?)(?:\s*·\s*(.+))?$/.exec(text)
    if (!current || (!rel && !field)) skipped.push(line)
    else if (rel) pending.push({ from: current, to: rel[2]!.trim(), cardinality: rel[1]!, label: rel[3]?.trim() })
    else current.fields.push({ name: field![1]!.trim(), type: field![2]!.trim(), note: field![3]?.trim() })
  }
  // A relation may name an entity written further down, or one with no lines of its own.
  for (const r of pending) r.from.relations.push({ to: entity(r.to).id, cardinality: r.cardinality, label: r.label })
  return entities.length ? { value: entities, skipped } : null
}

/** One risk on a risk card: an id for its place in the list, its title, kind and levels. */
export type RiskCardEntry = { id: string; title: string; kind: RiskKind; likelihood?: Level; impact?: Level }
const RISK_KINDS: Array<[RegExp, RiskKind]> = [[/^loose end:\s*/i, 'loose_end'], [/^follow-up:\s*/i, 'follow_up'], [/^risk:\s*/i, 'risk']]

/** A risk card: a risk per line as `- Title: likelihood low|medium|high, impact low|medium|high`. */
export function parseRiskCard(body: string): Parsed<RiskCardEntry[]> | null {
  const risks: RiskCardEntry[] = []
  const skipped: string[] = []
  for (const line of lines(body)) {
    const m = /^(.+):\s*((?:likelihood|impact)\b.*)$/i.exec(unbullet(line))
    if (!m) {
      skipped.push(line)
      continue
    }
    const level = (name: string) => new RegExp(`${name}\\s*:?\\s*(low|medium|high)\\b`, 'i').exec(m[2]!)?.[1]?.toLowerCase() as Level | undefined
    let title = m[1]!.trim()
    let kind: RiskKind = 'risk'
    for (const [re, k] of RISK_KINDS) if (re.test(title)) (title = title.replace(re, ''), (kind = k))
    risks.push({ id: `r${risks.length + 1}`, title, kind, likelihood: level('likelihood'), impact: level('impact') })
  }
  return risks.length ? { value: risks, skipped } : null
}

/** A threat model card: an input per line as `Actor -> Zone: what crosses | checked by: check | gap: what is missing`. */
export function parseThreatCard(body: string): Parsed<ThreatInput[]> | null {
  const inputs: ThreatInput[] = []
  const skipped: string[] = []
  for (const line of lines(body)) {
    const [first, ...rest] = line.split('|').map(s => s.trim())
    const a = arrowLine(first ?? '')
    if (!a) {
      skipped.push(line)
      continue
    }
    const field = (re: RegExp) => rest.map(p => re.exec(p)?.[1]?.trim()).find(v => v !== undefined) ?? ''
    inputs.push({ id: `t${inputs.length + 1}`, actor: a.from, zone: a.to, crosses: a.rest || 'input', check: field(/^(?:checked|stopped) by\s*:?\s*(.*)$/i), gap: field(/^gap\s*:?\s*(.*)$/i) })
  }
  return inputs.length ? { value: inputs, skipped } : null
}

/** What each kind of diagram card reads as. */
export type DiagramValue = {
  flow: FlowInput
  sequence: { trigger: string; steps: SequenceStepInput[] }
  lifecycle: LifecycleInput
  options: OptionsMatrix
  data: EntityInput[]
  risk: RiskCardEntry[]
  threat: ThreatInput[]
}
export type ParsedDiagram = { [K in DiagramKind]: { kind: K } & Parsed<DiagramValue[K]> }[DiagramKind]

const PARSERS: { [K in DiagramKind]: (body: string) => Parsed<DiagramValue[K]> | null } = {
  flow: parseFlowCard,
  sequence: parseSequenceCard,
  lifecycle: parseLifecycleCard,
  options: parseOptionsCard,
  data: parseDataModelCard,
  risk: parseRiskCard,
  threat: parseThreatCard
}

/** A diagram card's body read as its kind, or null when nothing in it can be drawn. */
export function parseDiagramCard(kind: DiagramKind, body: string): ParsedDiagram | null {
  const parsed = (PARSERS[kind] as (body: string) => Parsed<unknown> | null)(body)
  return parsed ? ({ kind, ...parsed } as ParsedDiagram) : null
}

/**
 * Each kind as the Add diagram menu offers it: its name, the card's starting title and size, a
 * short example body (in the exact format its parser reads, so the card draws at once), and the
 * one-line format the card shows when its text can't be read.
 */
export const DIAGRAM_CARDS: Record<DiagramKind, { label: string; title: string; size: { w: number; h: number }; hint: string; example: string }> = {
  flow: {
    label: 'Flow',
    title: 'How it fits together',
    size: { w: 620, h: 400 },
    hint: 'A part per line as `Name: what it does`, a flow per line as `A -> B: what moves`.',
    example: ['Browser: sends the sign-up form', 'API: checks and stores it', 'Database: keeps the accounts', 'Mailer: sends the welcome email', 'Browser -> API: POST /signup', 'API -> Database: insert account', 'API -> Mailer: welcome email'].join('\n')
  },
  sequence: {
    label: 'Sequence',
    title: 'Signing up, step by step',
    size: { w: 620, h: 420 },
    hint: 'An optional `Starts when: …`, then a step per line as `A -> B: what happens`.',
    example: ['Starts when: someone submits the sign-up form', 'Browser -> API: POST /signup', 'API -> Database: insert account', 'Database -> API: new id', 'API -> Browser: 201 Created'].join('\n')
  },
  lifecycle: {
    label: 'Lifecycle',
    title: 'A post’s lifecycle',
    size: { w: 700, h: 440 },
    hint: 'Optional `States:`, `Starts in:`, `Ends in:` lines, then `A -> B: trigger [if guard]` per line.',
    example: ['States: Draft, Review, Published, Archived', 'Starts in: Draft', 'Ends in: Archived', 'Draft -> Review: submit', 'Review -> Draft: request changes', 'Review -> Published: approve [if checks pass]', 'Published -> Archived: archive'].join('\n')
  },
  options: {
    label: 'Options matrix',
    title: 'Where to keep sessions',
    size: { w: 680, h: 340 },
    hint: '`Compared on: A | B | C`, then an option per line as `- Name (chosen): good | ok, a note | poor`.',
    example: ['Compared on: Speed | Cost | Simplicity', '- Redis (chosen): good, in memory | ok | ok', '- Postgres: ok | good, already run | good', '- Cookies: good | good | poor, size limits'].join('\n')
  },
  data: {
    label: 'Data model',
    title: 'Accounts and orders',
    size: { w: 660, h: 420 },
    hint: 'An entity name per line, then its `- field: type` and `- 1-n -> Other: label` lines.',
    example: ['User', '- id: uuid · key', '- email: text', '- 1-n -> Order: places', 'Order', '- id: uuid · key', '- total: money', '- n-1 -> Product: holds'].join('\n')
  },
  risk: {
    label: 'Risk matrix',
    title: 'Risks',
    size: { w: 680, h: 520 },
    hint: 'A risk per line as `- Title: likelihood low|medium|high, impact low|medium|high`.',
    example: ['- Token leaks into logs: likelihood low, impact high', '- Migration locks the table: likelihood medium, impact medium', '- Retry storm when the API is down: likelihood high, impact low'].join('\n')
  },
  threat: {
    label: 'Threat model',
    title: 'Who could attack it',
    size: { w: 720, h: 420 },
    hint: 'An input per line as `Actor -> Zone: what crosses | checked by: the check | gap: what is missing`.',
    example: ['Visitor -> API: sign-up form | checked by: schema validation', 'Webhook sender -> Worker: event payload | checked by: none | gap: signature not verified', 'Admin -> Admin console: role changes | checked by: SSO and a role check'].join('\n')
  }
}
