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
