/**
 * Diagram geometry, shared by the defense brief (SVG text) and the board (React SVG): the parts of
 * "How it works" laid out by how data flows, and sequence walk-throughs as lifelines. Pure: no
 * markup, no escaping; each renderer draws these shapes its own way.
 */

export type FlowInput = { parts: Array<{ id: string; name: string; does: string }>; flows: Array<{ from: string; to: string; label: string }> }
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
  const width = 40 + columns.length * W + Math.max(0, columns.length - 1) * GX
  const height = 40 + tallest * H + Math.max(0, tallest - 1) * GY + 30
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
