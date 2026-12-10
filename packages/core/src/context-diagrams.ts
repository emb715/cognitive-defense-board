/**
 * Two pictures of where a change sits, shared by the board (React SVG) and the defense brief (SVG
 * text): the threat model (trusted zones, hostile actors outside them, each untrusted input crossing
 * a boundary labelled with the check that stops it) and the system context (C4 levels 1 and 2: the
 * system, its people and neighbouring systems, and the containers inside it, the changed ones
 * marked). Pure: no markup, no escaping. Both are read back from the board's own cards.
 */
import { wrapText } from './diagrams.ts'

const short = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

// --- threat model --------------------------------------------------------------------------------

/** The Trust boundaries section's lead card: drawn from the boundary cards beside it. */
export const THREAT_TITLE = 'Threat model'
/** Where an input lands when a boundary card names no zone. */
export const DEFAULT_ZONE = 'The system'

/** One untrusted input: who sends it, what crosses, into which trusted zone, and what stops it. */
export type ThreatInput = { id: string; actor: string; zone: string; crosses: string; check: string; gap: string }

/** True when a check says there is none. */
export const noCheck = (check: string) => !check.trim() || /^(none|no check|not recorded|nothing|unchecked)\b/i.test(check.trim())
/** Red on the picture: nothing checks it, or a gap is known. */
export const isGap = (t: Pick<ThreatInput, 'check' | 'gap'>) => noCheck(t.check) || Boolean(t.gap.trim()) && !/^(none|no gap|not recorded)\b/i.test(t.gap.trim())

/** A boundary card back into its input: the title names the actor, the body lines the rest. */
export function threatOf(card: { id: string; title: string; body: string }): ThreatInput | null {
  const m = /^If (.+) is hostile$/i.exec(card.title.trim())
  if (!m) return null
  const field = (name: string) => new RegExp(`^${name}: (.*)$`, 'm').exec(card.body)?.[1]?.trim() ?? ''
  const reach = field('Can reach')
  const check = field('Stopped by')
  return {
    id: card.id,
    actor: m[1]!,
    zone: field('Crosses into') || DEFAULT_ZONE,
    crosses: field('Sends') || (reach && reach !== 'not recorded' ? reach : 'input'),
    check: check === 'not recorded' ? '' : check,
    gap: field('Gap')
  }
}

export type ThreatLayout = {
  width: number
  height: number
  actors: Array<{ name: string; x: number; y: number; w: number; h: number }>
  zones: Array<{ name: string; x: number; y: number; w: number; h: number }>
  /** One per input: the box inside its zone, the arrow in, where it crosses the boundary, and its label. */
  inputs: Array<{ id: string; gap: boolean; box: { x: number; y: number; w: number; h: number; text: string }; path: string; gate: { x: number; y: number }; label: { x: number; y: number; text: string } }>
}

/** Actors on the left, trusted zones stacked on the right, each input an arrow crossing into its zone. */
export function layoutThreat(inputs: ThreatInput[]): ThreatLayout {
  const AW = 170
  const AH = 48
  const GX = 330
  const ZX = 20 + AW + GX
  const ZW = 360
  const EH = 40
  const EG = 14
  const HEAD = 34
  const PAD = 16
  const ZGAP = 28
  const zoneNames: string[] = []
  for (const t of inputs) if (!zoneNames.some(z => z.toLowerCase() === t.zone.toLowerCase())) zoneNames.push(t.zone)
  const zones: ThreatLayout['zones'] = []
  const boxes = new Map<string, { x: number; y: number; w: number; h: number }>()
  let y = 20
  for (const name of zoneNames) {
    const inside = inputs.filter(t => t.zone.toLowerCase() === name.toLowerCase())
    const h = HEAD + inside.length * (EH + EG) - EG + PAD
    zones.push({ name: short(name, 40), x: ZX, y, w: ZW, h })
    inside.forEach((t, i) => boxes.set(t.id, { x: ZX + 24, y: y + HEAD + i * (EH + EG), w: ZW - 48, h: EH }))
    y += h + ZGAP
  }
  let height = Math.max(y - ZGAP + 20, 40)
  // Each actor beside the inputs it sends, pushed down where two would overlap.
  const actorNames: string[] = []
  for (const t of inputs) if (!actorNames.some(a => a.toLowerCase() === t.actor.toLowerCase())) actorNames.push(t.actor)
  const wanted = actorNames.map(name => {
    const mine = inputs.filter(t => t.actor.toLowerCase() === name.toLowerCase()).map(t => boxes.get(t.id)!)
    return { name, y: mine.reduce((n, b) => n + b.y + b.h / 2, 0) / mine.length - AH / 2 }
  })
  wanted.sort((a, b) => a.y - b.y)
  const actors: ThreatLayout['actors'] = []
  let floor = 20
  for (const a of wanted) {
    const ay = Math.max(floor, a.y)
    actors.push({ name: a.name, x: 20, y: ay, w: AW, h: AH })
    floor = ay + AH + 16
  }
  height = Math.max(height, floor + 4)
  const laid = inputs.map(t => {
    const a = actors.find(x => x.name.toLowerCase() === t.actor.toLowerCase())!
    const b = boxes.get(t.id)!
    const x1 = a.x + a.w
    const y1 = a.y + a.h / 2
    const y2 = b.y + b.h / 2
    // A short bend out of the actor, then straight in, so the label sits on the straight run.
    const bend = x1 + 110
    const gap = isGap(t)
    return {
      id: t.id,
      gap,
      box: { ...b, text: short(t.crosses, 44) },
      path: `M${x1} ${y1} C${x1 + 60} ${y1}, ${bend - 50} ${y2}, ${bend} ${y2} L${b.x - 6} ${y2}`,
      gate: { x: ZX, y: y2 },
      label: { x: ZX - 12, y: y2 - 7, text: short(noCheck(t.check) ? 'no check' : t.check, 30) }
    }
  })
  return { width: ZX + ZW + 20, height, actors: actors.map(a => ({ ...a, name: short(a.name, 24) })), zones, inputs: laid }
}

// --- system context ------------------------------------------------------------------------------

/** The "How it works" section's top card: the system the change lives in. */
export const CONTEXT_TITLE = 'System context'

export type ContextNode = { name: string; does: string; to?: string }
export type ContextInput = {
  summary: string
  system: { name: string; does: string }
  people: ContextNode[]
  externals: ContextNode[]
  containers: Array<{ name: string; does: string; changed: boolean }>
}

const SEP = ' — '
const ARROW = ' → '
const flat = (s: string) => s.replace(/\s*\n\s*/g, ' ').replace(/ → /g, ' to ').replace(/ — /g, ', ')
const node = (kind: string, n: { name: string; does: string; to?: string }) => `${kind}: ${flat(n.name)}${n.does ? `${SEP}${flat(n.does)}` : ''}${n.to ? `${ARROW}${flat(n.to)}` : ''}`

/** The context card's body: the summary, then one line per box (`Person: name — does → container`). */
export function contextBody(c: ContextInput): string {
  return [
    c.summary,
    node('System', c.system),
    ...c.people.map(p => node('Person', p)),
    ...c.containers.map(k => node(k.changed ? 'Changed' : 'Container', k)),
    ...c.externals.map(e => node('External', e))
  ]
    .filter(Boolean)
    .join('\n')
}

/** A context card's body back into its boxes; lines that name no box are the summary. */
export function parseContext(body: string): ContextInput | null {
  const out: ContextInput = { summary: '', system: { name: '', does: '' }, people: [], externals: [], containers: [] }
  const summary: string[] = []
  for (const line of body.split('\n')) {
    const m = /^(System|Person|External|Container|Changed): (.+?)(?: — (.*?))?(?: → (.+))?$/.exec(line.trim())
    if (!m) {
      if (line.trim()) summary.push(line.trim())
      continue
    }
    const n: ContextNode = { name: m[2]!.trim(), does: m[3]?.trim() ?? '' }
    if (m[4]?.trim()) n.to = m[4].trim()
    if (m[1] === 'System') out.system = { name: n.name, does: n.does }
    else if (m[1] === 'Person') out.people.push(n)
    else if (m[1] === 'External') out.externals.push(n)
    else out.containers.push({ name: n.name, does: n.does, changed: m[1] === 'Changed' })
  }
  out.summary = summary.join('\n')
  return out.system.name || out.containers.length ? out : null
}

type Box = { name: string; lines: string[]; x: number; y: number; w: number; h: number }
export type ContextLayout = {
  width: number
  height: number
  system: Box
  people: Box[]
  containers: Array<Box & { changed: boolean }>
  externals: Box[]
  /** Who uses what: people into the system, the system out to its neighbours. */
  edges: Array<{ from: string; to: string; path: string }>
}

/** People on top, the system as a dashed boundary holding its containers, neighbouring systems on the right. */
export function layoutContext(c: ContextInput): ContextLayout {
  const BW = 190
  const BH = 72
  const G = 30
  const PAD = 24
  const HEAD = 44
  const cols = Math.min(3, Math.max(1, c.containers.length))
  const rows = Math.ceil(c.containers.length / cols)
  const sysW = c.containers.length ? cols * BW + (cols - 1) * G + PAD * 2 : BW + 80
  const sysH = c.containers.length ? HEAD + rows * BH + (rows - 1) * G + PAD : BH + 30
  const peopleW = c.people.length * BW + Math.max(0, c.people.length - 1) * G
  const left = 20 + Math.max(0, (peopleW - sysW) / 2)
  const sysY = c.people.length ? 20 + BH + 70 : 20
  const system: Box = { name: short(c.system.name || 'The system', 34), lines: c.containers.length ? [] : wrapText(c.system.does, 30, 2), x: left, y: sysY, w: sysW, h: sysH }
  const pLeft = system.x + sysW / 2 - peopleW / 2
  const people = c.people.map((p, i) => ({ name: short(p.name, 24), lines: wrapText(p.does, 28, 2), x: pLeft + i * (BW + G), y: 20, w: BW, h: BH }))
  // The containers people use go in the top row, so their arrows reach them without crossing another box.
  const used = new Set(c.people.map(p => p.to?.toLowerCase()).filter(Boolean))
  const order = c.containers.map((_, i) => i).sort((a, b) => Number(used.has(c.containers[b]!.name.toLowerCase())) - Number(used.has(c.containers[a]!.name.toLowerCase())))
  const slot = new Map(order.map((k, i) => [k, i]))
  const containers = c.containers.map((k, i) => ({
    name: short(k.name, 24),
    lines: wrapText(k.does, 28, 2),
    changed: k.changed,
    x: system.x + PAD + (slot.get(i)! % cols) * (BW + G),
    y: sysY + HEAD + Math.floor(slot.get(i)! / cols) * (BH + G),
    w: BW,
    h: BH
  }))
  const exX = system.x + sysW + 110
  const externals = c.externals.map((e, i) => ({ name: short(e.name, 24), lines: wrapText(e.does, 28, 2), x: exX, y: sysY + i * (BH + 24), w: BW, h: BH }))
  const find = (name?: string) => (name ? c.containers.findIndex(k => k.name.toLowerCase() === name.toLowerCase()) : -1)
  const edges: ContextLayout['edges'] = []
  c.people.forEach((p, i) => {
    const from = people[i]!
    const k = find(p.to)
    const x1 = from.x + from.w / 2
    const y1 = from.y + from.h
    const t = k >= 0 ? containers[k]! : null
    const x2 = t ? t.x + t.w / 2 : Math.min(system.x + system.w - 20, Math.max(system.x + 20, x1))
    const y2 = (t ? t.y : system.y) - 6
    edges.push({ from: p.name, to: t ? c.containers[k]!.name : c.system.name, path: `M${x1} ${y1} C${x1} ${y1 + 40}, ${x2} ${y2 - 40}, ${x2} ${y2}` })
  })
  c.externals.forEach((e, i) => {
    const to = externals[i]!
    const k = find(e.to)
    const s = k >= 0 ? containers[k]! : null
    const x1 = s ? s.x + s.w : system.x + system.w
    const y1 = s ? s.y + s.h / 2 : Math.min(system.y + system.h - 10, to.y + to.h / 2)
    const x2 = to.x - 6
    const y2 = to.y + to.h / 2
    const mid = (x1 + x2) / 2
    edges.push({ from: s ? c.containers[k]!.name : c.system.name, to: e.name, path: `M${x1} ${y1} C${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}` })
  })
  const right = externals.length ? exX + BW : system.x + sysW
  const bottom = Math.max(system.y + sysH, ...externals.map(e => e.y + e.h))
  return { width: Math.max(right, pLeft + peopleW) + 20, height: bottom + 20, system, people, containers, externals, edges }
}
