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
