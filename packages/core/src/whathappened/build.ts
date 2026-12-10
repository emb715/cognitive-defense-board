import type { EvidenceStore } from '../evidence/store.ts'
import type { EvidenceRecord } from '../evidence/types.ts'
import { GAP } from '../geometry.ts'
import { uid } from '../ids.ts'
import type { ModelRunner } from '../model.ts'
import type { BoardStore } from '../store.ts'
import type { Board, CardRole, ItemData, NoteColor } from '../types.ts'
import { diffCardBody, diffsOf } from '../defense/diffs.ts'
import { areaOf, changeMap, connectionLabel, episodes, withImports, type ChangeMap, type Episode } from './analyze.ts'
import { normalizeFindings, synthesizeInPasses, type DataStructure, type Findings, type Lifecycle } from './findings.ts'
import { buildPack, type EvidencePack } from './pack.ts'
import { dependentsOf, type ImpactCard } from './dependents.ts'
import { anchorLifecycles, anchorSequences } from './anchors.ts'
import { dataHome } from '../db.ts'
import { CONTEXT_TITLE, THREAT_TITLE, contextBody, layoutContext, layoutThreat, parseContext, threatOf } from '../context-diagrams.ts'
import { GLOSSARY_TITLE, glossaryBody } from '../glossary.ts'
import {
  DATA_MODEL_TITLE, episodeStats, HEAT_SHAPE, HEAT_TITLE, IMPACT_TITLE, impactStats, layoutEntities, layoutFlow, layoutImpact, layoutOptions, layoutRiskMatrix, layoutSequence, layoutStates, layoutTimeline, OPTIONS_TITLE, optionsLines, RISK_TITLE, riskLines, TIMELINE_TITLE, transitionLine, type OptionsMatrix
} from '../diagrams.ts'

type Placed = ItemData & { id: string }
/** `size`: a card drawn as a diagram, sized to it; it takes a row of its own. */
type Card = { title: string; body: string; role: CardRole; evidence: string[]; area?: string; key?: string; size?: { w: number; h: number } }

const CARD_W = 340
const HEAD = 64

/** Roughly how tall a card must be to show its body without scrolling. */
function cardHeight(card: Card): number {
  const lines = card.body.split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 44)), 0)
  return Math.min(480, Math.max(130, 92 + lines * 19))
}

/** A titled section: cards in rows of `cols`. Returns its items, size and the id each card got. */
function section(title: string, color: NoteColor, cards: Card[], cols: number, x: number, y: number): { items: Placed[]; w: number; h: number; ids: Map<string, string>; group: string } {
  const group = uid('i')
  const ids = new Map<string, string>()
  const items: Placed[] = []
  // Rows of `cols` cards; a card with its own size (a diagram) gets a row to itself.
  const rows: Card[][] = []
  for (const card of cards) {
    const last = rows.at(-1)
    if (card.size || !last || last.length >= cols || last[0]!.size) rows.push([card])
    else last.push(card)
  }
  let rowY = y + HEAD
  let widest = 0
  for (const row of rows) {
    const rowH = Math.max(...row.map(c => c.size?.h ?? cardHeight(c)))
    let cx = x + GAP
    for (const card of row) {
      const id = uid('i')
      if (card.key) ids.set(card.key, id)
      const w = card.size?.w ?? CARD_W
      items.push({
        id,
        kind: 'card',
        title: card.title,
        body: card.body,
        by: 'claude',
        role: card.role,
        evidence: card.evidence.length ? card.evidence : undefined,
        area: card.area,
        group,
        x: cx,
        y: rowY,
        w,
        h: rowH
      })
      cx += w + GAP
    }
    widest = Math.max(widest, cx - GAP - x)
    rowY += rowH + GAP
  }
  const w = Math.max(widest + GAP, GAP * 2 + CARD_W)
  const h = Math.max(rowY - y, HEAD + 80)
  items.unshift({ id: group, kind: 'group', title, color, x, y, w, h })
  return { items, w, h, ids, group }
}

/** Card chrome around a diagram: the title bar, padding, a text block under it, and the citation row. */
const CHROME = { head: 48, pad: 24, cites: 44 }
/** The citation row wraps: about four chips fit a 1000px line, each extra line ~26px. */
const citesHeight = (count: number, width: number) => CHROME.cites + Math.max(0, Math.ceil(Math.min(count, 13) / Math.max(1, Math.floor(width / 260))) - 1) * 26
const textHeight = (text: string, width: number) => (text ? text.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / Math.max(20, Math.floor(width / 8)))), 0) * 20 + 12 : 0)
/** A card sized to show a diagram at its own scale (wide ones capped), with `text` under it. */
function diagramSize(d: { width: number; height: number }, text = '', cites = 0): { w: number; h: number } {
  const w = Math.min(1600, Math.max(CARD_W, d.width + CHROME.pad))
  const scale = Math.min(1, (w - CHROME.pad) / d.width)
  // A little slack: the text and source-row estimates can run a line short when they wrap.
  return { w, h: Math.round(CHROME.head + d.height * scale + textHeight(text, w) + citesHeight(cites, w) + 24) }
}

/** The heat-map card at a given width: the tiles keep the drawing's 10:3 shape, the legend under them. */
const HEAT_LEGEND = "Each tile is an area, sized by lines changed. Its colour is how you defended it: green defended, amber shaky, red can't explain, grey not asked yet. Click a tile to go to its card."
function heatSize(w: number): { w: number; h: number } {
  return { w, h: Math.round(CHROME.head + ((w - CHROME.pad) * HEAT_SHAPE.h) / HEAT_SHAPE.w + textHeight(HEAT_LEGEND, w) + citesHeight(12, w)) }
}

const IMPACT_LEGEND = 'Left: code outside the change that depends on it, by area. Right: the changed areas it reaches into. Thicker lines, more places. Click an area to go to its card.'

const TIMELINE_LEGEND = 'One column per day (per week on long changes), one row per kind of activity; bigger dots, more of it. Click a column to go to that day.'

const OPTIONS_LEGEND = 'Each decision as a matrix: its options across, what they were weighed on down. The outlined column is what was chosen; a red flag marks a choice only the agent argued for. Click a decision to go to its card.'

const RISK_LEGEND = 'Each risk is a dot, placed by how likely it is to bite (across) and how bad it would be (up); numbered in the order of the cards below. Filled dots are risks, rings are loose ends, squares are follow-ups. Click one to go to its card.'

/** A decision's options and criteria as the matrix its card carries, or null without them. */
export function decisionMatrix(d: Findings['decisions'][number]): OptionsMatrix | null {
  if (!d.criteria || !d.options || d.criteria.length < 2 || d.options.length < 2) return null
  return {
    criteria: d.criteria,
    options: d.options.map(o => ({
      name: o.name,
      chosen: o.chosen,
      inferred: o.inferred,
      cells: d.criteria!.map(c => {
        const r = o.ratings.find(x => x.criterion === c)
        return r ? { rating: r.rating, note: r.note } : { note: '' }
      })
    }))
  }
}

const orNot = (text: string) => text || 'not recorded'

const DATA_MODEL_LEGEND = 'Each box is a data structure with its fields; lines are relations, with how many on each end. Click a box to go to its card.'

/** A lifecycle card's body: its states, where it starts and ends, then one line per transition (read back by `parseLifecycle`). */
export function lifecycleBody(l: Lifecycle): string {
  return [`States: ${l.states.join(', ')}`, l.initial ? `Starts in: ${l.initial}` : '', l.finals.length ? `Ends in: ${l.finals.join(', ')}` : '', ...l.transitions.map(transitionLine)].filter(Boolean).join('\n')
}

/** A data structure card's body: the four answers, then its fields and relations (read back by `parseDataModel`). */
export function dataBody(d: DataStructure): string {
  return [
    `Shape: ${d.shape}`,
    `Read and written: ${orNot(d.readWrite)}`,
    `As load grows: ${orNot(d.cost)}`,
    `Why: ${orNot(d.why)}`,
    ...(d.fields?.length ? ['Fields:', ...d.fields.map(f => `- ${f.name}: ${f.type}${f.note ? ` · ${f.note}` : ''}`)] : []),
    ...(d.relations?.length ? ['Relations:', ...d.relations.map(r => `- ${r.cardinality}${r.cardinality ? ' ' : ''}→ ${r.to}${r.label ? ` · ${r.label}` : ''}`)] : [])
  ].join('\n')
}

const THREAT_LEGEND = 'Dashed regions are the parts of the system you trust; actors sit outside them. Each arrow is an untrusted input crossing in, labelled with the check that stops it. Red: no check, or a known gap. Click an input to go to its card.'

/** The glossary card: wide, on a row of its own, tall enough for every term. */
const GLOSSARY_W = 2 * CARD_W + GAP
const glossarySize = (body: string, terms: number, cites: number) => ({ w: GLOSSARY_W, h: Math.round(CHROME.head + textHeight(body, GLOSSARY_W - CHROME.pad) + terms * 6 + citesHeight(cites, GLOSSARY_W)) })

/** The boundary card's body; the threat model reads Sends, Crosses into, Stopped by and Gap back from it. */
const boundaryBody = (b: Findings['boundaries'][number]) =>
  [b.crosses ? `Sends: ${b.crosses}` : '', b.zone ? `Crosses into: ${b.zone}` : '', `Can reach: ${orNot(b.canReach)}`, `Stopped by: ${orNot(b.check)}`, b.gap ? `Gap: ${b.gap}` : ''].filter(Boolean).join('\n')

/** The system context card's body, with dependents' evidence for boxes in an area the scan found. */
function contextCard(findings: Findings, dependents: ImpactCard[]): Card | null {
  const c = findings.context
  if (!c) return null
  const body = contextBody({
    summary: c.summary,
    system: { name: c.system, does: c.does },
    people: c.actors.map(a => ({ name: a.name, does: a.does, to: a.to })),
    externals: c.neighbours.map(n => ({ name: n.name, does: n.does, to: n.to })),
    containers: c.containers.map(k => ({ name: k.name, does: k.does, changed: k.changed }))
  })
  const scanned = (area?: string) => (area ? dependents.filter(d => d.area === area).flatMap(d => d.evidence.slice(0, 2)) : [])
  const evidence = [...new Set([...c.evidence, ...[...c.actors, ...c.neighbours, ...c.containers].flatMap(x => [...x.evidence, ...scanned(x.area)])])].slice(0, 20)
  const parsed = parseContext(body)
  if (!parsed) return null
  return { key: '__context', title: CONTEXT_TITLE, body, role: 'context', evidence, size: diagramSize(layoutContext(parsed), parsed.summary, evidence.length) }
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

function areaCards(map: ChangeMap, findings: Findings): Card[] {
  return map.areas.map(area => {
    const note = findings.areas.find(a => a.name === area.name)
    const files = area.files.slice(0, 6).map(f => `${area.added.includes(f) ? '+ ' : area.deleted.includes(f) ? '− ' : '· '}${f}`)
    const body = [
      note?.whatChanged,
      note?.before ? `Before: ${note.before}` : '',
      note?.after ? `After: ${note.after}` : '',
      `${plural(area.files.length, 'file')}, +${area.additions} −${area.deletions}, ${plural(area.commits.length, 'commit')}`,
      ...files,
      area.files.length > 6 ? `… ${area.files.length - 6} more` : '',
      ...area.renamed.slice(0, 3).map(r => `renamed ${r.from} → ${r.to}`)
    ]
      .filter(Boolean)
      .join('\n')
    return { key: area.name, title: area.name, body, role: 'area' as const, area: area.name, evidence: [...new Set([...(note?.evidence ?? []), ...area.evidence.slice(0, 12)])] }
  })
}

const KIND_LABEL = { risk: 'Risk', loose_end: 'Loose end', follow_up: 'Follow-up' } as const
const STATUS_LABEL = { done: 'Done as planned', changed: 'Changed', dropped: 'Dropped', added: 'Added along the way' } as const
const OWNER_LABEL = {
  person: 'Reason given by: you',
  reviewer: 'Reason given by: a reviewer',
  agent: 'Red flag: the agent picked it. No person gave the reason; make it yours or revisit it.',
  unclear: 'Whose reason: not recorded'
} as const

/** The section titles a build owns, so "Explain again" can replace them and nothing else. */
export const SECTION_TITLES = [
  'Summary', 'How it works', 'Sequences', 'Lifecycles', 'What was asked for', 'Change map', 'Before and after', 'System impact', 'Decisions', 'Data structures', 'Trust boundaries',
  'Failure modes', 'Invariants and contracts', 'Risks, loose ends and follow-ups', 'Plan vs. actual', 'Timeline', 'Study cards'
]

/** Lay a "What happened" board out from the analysis and the findings. Top-left at (0, 0). */
export function layoutWhatHappened(changeName: string, map: ChangeMap, timeline: Episode[], findings: Findings, dependents: ImpactCard[] = [], records: EvidenceRecord[] = []): Placed[] {
  const out: Placed[] = [{ id: uid('i'), kind: 'text', text: `What happened: ${changeName}`, size: 'title', x: 0, y: -120 }]
  let y = 0
  const place = (s: ReturnType<typeof section>) => {
    out.push(...s.items)
    return s
  }
  const below = (s: { h: number }) => (y += s.h + GAP * 3)
  /** Two sections side by side on one row. */
  const pair = (left: [string, NoteColor, Card[]] | null, right: [string, NoteColor, Card[]] | null) => {
    let x = 0
    let h = 0
    for (const spec of [left, right]) {
      if (!spec || spec[2].length === 0) continue
      const s = place(section(spec[0], spec[1], spec[2], 2, x, y))
      x += s.w + GAP * 3
      h = Math.max(h, s.h)
    }
    if (h) y += h + GAP * 3
  }

  // The glossary sits under the summary: the words a reader needs before the rest.
  const terms = findings.glossary ?? []
  const glossary: Card[] = terms.length
    ? (() => {
        const body = glossaryBody(terms)
        const evidence = [...new Set(terms.flatMap(t => t.evidence))].slice(0, 20)
        return [{ key: '__glossary', title: GLOSSARY_TITLE, body, role: 'glossary' as const, evidence, size: glossarySize(body, terms.length, evidence.length) }]
      })()
    : []
  below(place(section('Summary', 'yellow', [{ title: 'In short', body: findings.summary || 'No summary was written.', role: 'summary', evidence: findings.summaryEvidence }, ...glossary], 1, 0, y)))

  // How does it work? The parts and the data flow, drawn as one diagram.
  const o = findings.overview
  const context = contextCard(findings, dependents)
  if (o.parts.length || context) {
    const cards: Card[] = [
      // The system around the change first (C4 levels 1 and 2), then the change's own parts.
      ...(context ? [context] : []),
      // The lead card draws the parts and flows as one diagram (on the board and in the brief).
      ...(o.parts.length && (o.summary || o.flows.length)
        ? [{ key: '__overview', title: 'How it works', body: o.summary, role: 'overview' as const, evidence: o.evidence, size: diagramSize(layoutFlow({ parts: o.parts.map(p => ({ id: p.name.toLowerCase(), name: p.name, does: p.does })), flows: o.flows.map(f => ({ from: f.from.toLowerCase(), to: f.to.toLowerCase(), label: f.carries })) }), o.summary, o.evidence.length) }]
        : []),
      ...o.parts.map(p => ({ key: p.name.toLowerCase(), title: p.name, body: `${p.does}${p.area ? `\nArea: ${p.area}` : ''}`, role: 'overview' as const, area: p.area, evidence: p.evidence }))
    ]
    const s = place(section('How it works', 'blue', cards, 4, 0, y))
    for (const f of o.flows) {
      const from = s.ids.get(f.from.toLowerCase())
      const to = s.ids.get(f.to.toLowerCase())
      if (from && to) out.push({ id: uid('i'), kind: 'arrow', from, to, label: f.carries || undefined, evidence: f.evidence.length ? f.evidence : undefined })
    }
    below(s)
  }

  // Walk-throughs: each scenario step by step, each step at the line of code that does it.
  if (findings.sequences.length) {
    const cards: Card[] = findings.sequences.map(seq => ({
      title: seq.title,
      body: [
        seq.trigger ? `Starts when: ${seq.trigger}` : '',
        ...seq.steps.map((st, i) => `${i + 1}. ${st.from} → ${st.to}: ${st.label}${st.anchored ? ` (${st.path}:${st.line})` : st.path ? ` (${st.path}, line not found)` : ''}`)
      ]
        .filter(Boolean)
        .join('\n'),
      role: 'sequence',
      evidence: [...new Set([...seq.steps.flatMap(st => st.evidence), ...seq.evidence])],
      // Drawn as lifelines; the trigger reads under the diagram.
      size: diagramSize(layoutSequence(seq.steps.map((st, i) => ({ n: i + 1, from: st.from, to: st.to, label: st.label }))), seq.trigger ? `Starts when: ${seq.trigger}` : '', new Set([...seq.steps.flatMap(st => st.evidence), ...seq.evidence]).size)
    }))
    below(place(section('Sequences', 'blue', cards, 2, 0, y)))
  }

  // Lifecycles: each as a state diagram, its transitions as lines the board reads back.
  if (findings.lifecycles.length) {
    const cards: Card[] = findings.lifecycles.map(l => {
      const evidence = [...new Set([...l.evidence, ...l.transitions.flatMap(t => t.evidence)])]
      return { title: l.name, body: lifecycleBody(l), role: 'lifecycle', area: l.area, evidence, size: diagramSize(layoutStates(l), '', evidence.length) }
    })
    below(place(section('Lifecycles', 'blue', cards, 2, 0, y)))
  }

  if (map.areas.length) {
    // A heat map first: one tile per area, sized by lines changed (the board draws it from the area cards).
    const heat: Card = {
      title: HEAT_TITLE,
      body: HEAT_LEGEND,
      role: 'area',
      evidence: [...new Set(map.areas.flatMap(a => a.evidence.slice(0, 2)))].slice(0, 12),
      size: heatSize(Math.min(4, map.areas.length) * CARD_W + (Math.min(4, map.areas.length) - 1) * GAP)
    }
    const areas = place(section(`Change map${map.otherFiles ? ` (and ${plural(map.otherFiles, 'file')} elsewhere)` : ''}`, 'blue', [...(map.areas.length > 1 ? [heat] : []), ...areaCards(map, findings)], 4, 0, y))
    for (const c of map.connections) {
      const from = areas.ids.get(c.from)
      const to = areas.ids.get(c.to)
      if (from && to) out.push({ id: uid('i'), kind: 'arrow', from, to, label: connectionLabel(c), evidence: c.evidence.length ? c.evidence : undefined })
    }
    below(areas)
  }

  // Before and after: the most-changed files as real diffs, one card each (drawn side by side on the board).
  const diffs = diffsOf(records).slice(0, 4)
  if (diffs.length) {
    const w = 3 * CARD_W + 2 * GAP
    const cards: Card[] = diffs.map(d => {
      const rows = d.hunks.reduce((n, h) => n + 1 + h.rows.length, 0)
      return { title: d.path, body: diffCardBody(d), role: 'diff', area: areaOf(d.path), evidence: [d.record], size: { w, h: Math.min(900, Math.round(CHROME.head + 30 + 28 + rows * 18 + CHROME.cites)) } }
    })
    below(place(section('Before and after', 'green', cards, 1, 0, y)))
  }

  // System impact: what the scan found depending on the change (cited at file:line), then the model's reading of it.
  const impact: Card[] = [
    ...dependents.map(d => ({ title: `Depends on it: ${d.title}`, body: d.body, role: 'impact' as const, area: d.area, evidence: d.evidence })),
    ...findings.impact.map(i => ({ title: i.area, body: i.how, role: 'impact' as const, area: i.area, evidence: i.evidence }))
  ]
  // A graph first: which outside areas depend on which changed ones (drawn from the cards it leads).
  const graphable = dependents.map((d, i) => ({ id: String(i), ...impactStats(`Depends on it: ${d.title}`, d.body)! })).filter(d => d.area && d.into.length)
  if (graphable.length) {
    const w = 3 * CARD_W + 2 * GAP
    const l = layoutImpact(graphable)
    impact.unshift({
      title: IMPACT_TITLE,
      body: IMPACT_LEGEND,
      role: 'impact',
      evidence: [...new Set(dependents.flatMap(d => d.evidence.slice(0, 2)))].slice(0, 12),
      size: { w, h: Math.round(CHROME.head + ((w - CHROME.pad) * l.height) / l.width + textHeight(IMPACT_LEGEND, w) + citesHeight(12, w)) }
    })
  }
  if (impact.length) below(place(section('System impact', 'peach', impact, 3, 0, y)))

  // The decision log: what was asked for, then each decision says which of it it serves.
  if (findings.requirements.length) {
    const by = { person: 'You asked', reviewer: 'A reviewer asked', plan: 'The plan said' } as const
    below(place(section('What was asked for', 'yellow', findings.requirements.map(q => ({ title: `${q.id} · ${by[q.by]}`, body: q.text, role: 'requirement' as const, evidence: q.evidence })), 3, 0, y)))
  }

  if (findings.decisions.length) {
    const serves = (d: Findings['decisions'][number]) =>
      findings.requirements.length === 0 ? '' : d.serves.length ? `Serves: ${d.serves.join(', ')}` : 'Serves: nothing that was asked for. The agent decided this on its own.'
    const matrices = findings.decisions.map(decisionMatrix)
    const cards: Card[] = findings.decisions.map((d, i) => ({
      title: d.title,
      body: [
        `Decided: ${d.decided}`,
        `Options: ${d.alternatives.length ? d.alternatives.join('; ') : 'no alternatives recorded'}`,
        `Why it won: ${orNot(d.why)}`,
        `Trade-offs: ${d.tradeoffs.length ? d.tradeoffs.join('; ') : 'none recorded'}`,
        ...(matrices[i] ? optionsLines(matrices[i]!) : []),
        serves(d),
        OWNER_LABEL[d.owner]
      ]
        .filter(Boolean)
        .join('\n'),
      role: 'decision',
      area: d.area,
      // An option's own citations back its column of the matrix.
      evidence: [...new Set([...d.evidence, ...(matrices[i] ? (d.options ?? []).flatMap(o => o.evidence) : [])])]
    }))
    // A matrix per compared decision first (drawn from the decision cards it leads).
    const compared = findings.decisions.flatMap((d, i) => (matrices[i] ? [{ id: String(i), title: d.title, matrix: matrices[i]!, redFlag: d.owner === 'agent' }] : []))
    if (compared.length) {
      const evidence = [...new Set(compared.flatMap(c => cards[Number(c.id)]!.evidence.slice(0, 2)))].slice(0, 12)
      cards.unshift({ title: OPTIONS_TITLE, body: OPTIONS_LEGEND, role: 'decision', evidence, size: diagramSize(layoutOptions(compared), OPTIONS_LEGEND, evidence.length) })
    }
    below(place(section('Decisions', 'purple', cards, 3, 0, y)))
  }

  // Data structures, led by a data model when any of them shows fields or relations (drawn from the cards it leads).
  const data: Card[] = findings.dataStructures.map(d => ({ title: d.name, body: dataBody(d), role: 'data' as const, area: d.area, evidence: [...new Set([...d.evidence, ...(d.relations ?? []).flatMap(r => r.evidence)])] }))
  if (findings.dataStructures.some(d => d.fields?.length || d.relations?.length)) {
    const evidence = [...new Set(data.flatMap(c => c.evidence.slice(0, 3)))].slice(0, 12)
    const model = layoutEntities(findings.dataStructures.map(d => ({ id: d.name, name: d.name, fields: d.fields ?? [], relations: d.relations ?? [], note: d.shape })))
    data.unshift({ title: DATA_MODEL_TITLE, body: DATA_MODEL_LEGEND, role: 'data', evidence, size: diagramSize(model, DATA_MODEL_LEGEND, evidence.length) })
  }
  pair(
    ['Data structures', 'green', data],
    ['Trust boundaries', 'pink', boundaryCards(findings)]
  )

  pair(
    ['Failure modes', 'peach', findings.failures.map(f => ({ title: f.mode.split(/[.;:]/)[0]!.slice(0, 80) || 'Failure', body: [`Fails when: ${f.mode}`, `User sees: ${orNot(f.userSees)}`, `Signal: ${orNot(f.signal)}`].join('\n'), role: 'failure' as const, area: f.area, evidence: f.evidence }))],
    ['Invariants and contracts', 'green', findings.invariants.map(i => ({ title: i.title, body: `Relies on: ${i.reliesOn}\nBreaks if: ${orNot(i.breaksIf)}`, role: 'invariant' as const, area: i.area, evidence: i.evidence }))]
  )

  const risks: Card[] = findings.risks.map(r => ({ title: `${KIND_LABEL[r.kind]}: ${r.title}`, body: [r.detail || r.title, ...riskLines(r.likelihood, r.impact)].join('\n'), role: r.kind, area: r.area, evidence: r.evidence }))
  // A grid first, when any risk is rated: likelihood across, impact up (drawn from the cards it leads).
  if (findings.risks.some(r => r.likelihood && r.impact)) {
    const evidence = [...new Set(findings.risks.flatMap(r => r.evidence.slice(0, 2)))].slice(0, 12)
    const l = layoutRiskMatrix(findings.risks.map((r, i) => ({ id: String(i), title: r.title, kind: r.kind, likelihood: r.likelihood, impact: r.impact })))
    risks.unshift({ title: RISK_TITLE, body: RISK_LEGEND, role: 'risk', evidence, size: diagramSize(l, RISK_LEGEND, evidence.length) })
  }
  if (risks.length) below(place(section('Risks, loose ends and follow-ups', 'pink', risks, 3, 0, y)))

  if (findings.planVsActual.length) {
    const cards: Card[] = findings.planVsActual.map(p => ({
      title: STATUS_LABEL[p.status],
      body: [`Planned: ${p.planned || '(not in the plan)'}`, `Actual: ${p.actual || '(not done)'}`, p.why ? `Why: ${p.why}` : ''].filter(Boolean).join('\n'),
      role: 'plan',
      evidence: p.evidence
    }))
    below(place(section('Plan vs. actual', 'peach', cards, 3, 0, y)))
  }

  if (timeline.length) {
    const cards: Card[] = timeline.map((e, i) => ({ key: String(i), title: e.label, body: e.lines.join('\n') || 'Activity', role: 'timeline', evidence: e.evidence }))
    // A strip first, when there is more than one day: activity by day and kind (drawn from these cards).
    const cols = Math.min(5, cards.length)
    const strip: Card[] = []
    if (cards.length > 1) {
      const l = layoutTimeline(cards.map((c, i) => ({ id: String(i), label: c.title, stats: episodeStats(c.body) })))
      // Its own drawing's width: a two-day strip stays small instead of stretching to the row.
      const w = Math.max(CARD_W, Math.min(1600, l.width + CHROME.pad))
      const evidence = [...new Set(timeline.flatMap(e => e.evidence.slice(0, 2)))].slice(0, 12)
      strip.push({ title: TIMELINE_TITLE, body: TIMELINE_LEGEND, role: 'timeline', evidence, size: { w, h: Math.round(CHROME.head + ((w - CHROME.pad) * l.height) / l.width + textHeight(TIMELINE_LEGEND, w) + citesHeight(evidence.length, w)) } })
    }
    const s = place(section('Timeline', 'yellow', [...strip, ...cards], cols, 0, y))
    for (let i = 1; i < cards.length; i += 1) {
      const from = s.ids.get(String(i - 1))
      const to = s.ids.get(String(i))
      if (from && to) out.push({ id: uid('i'), kind: 'arrow', from, to })
    }
  }
  return out
}

/** The boundary cards, led by the threat model drawn from them (zones, actors, inputs crossing in). */
function boundaryCards(findings: Findings): Card[] {
  const cards: Card[] = findings.boundaries.map(b => ({ title: `If ${b.actor} is hostile`, body: boundaryBody(b), role: 'boundary' as const, area: b.area, evidence: b.evidence }))
  const inputs = cards.map((c, i) => threatOf({ id: String(i), title: c.title, body: c.body })).filter((t): t is NonNullable<typeof t> => t !== null)
  if (!inputs.length) return cards
  const evidence = [...new Set(findings.boundaries.flatMap(b => b.evidence.slice(0, 2)))].slice(0, 12)
  return [{ title: THREAT_TITLE, body: THREAT_LEGEND, role: 'boundary', evidence, size: diagramSize(layoutThreat(inputs), THREAT_LEGEND, evidence.length) }, ...cards]
}

/** Every record a change covers, paging through the timeline. */
export function allRecords(evidence: EvidenceStore, changeId: string): EvidenceRecord[] {
  const out: EvidenceRecord[] = []
  for (let offset = 0; ; offset += 2000) {
    const page = evidence.timeline(changeId, { limit: 2000, offset })
    out.push(...page.records)
    if (out.length >= page.total || page.records.length === 0) return out
  }
}

/** The evidence pack and area names for a change: what a chat reads before writing findings itself. */
export function packFor(evidence: EvidenceStore, changeId: string): { pack: EvidencePack; areas: string[]; map: ChangeMap; records: EvidenceRecord[] } {
  const records = allRecords(evidence, changeId)
  const map = changeMap(records)
  return { pack: buildPack(records), areas: map.areas.map(a => a.name), map, records }
}

const BUILT_ROLES = new Set(['diff', 'summary', 'overview', 'sequence', 'lifecycle', 'requirement', 'area', 'impact', 'decision', 'data', 'boundary', 'failure', 'invariant', 'risk', 'loose_end', 'follow_up', 'plan', 'timeline', 'study', 'context', 'glossary'])

/** Items a previous build placed: its sections, finding cards, their arrows, and the title. The person's own items stay. */
export function builtItems(board: Board): string[] {
  return board.items
    .filter(
      i =>
        (i.kind === 'card' && i.role && BUILT_ROLES.has(i.role)) ||
        (i.kind === 'group' && SECTION_TITLES.some(t => i.title === t || i.title.startsWith(`${t} (`))) ||
        (i.kind === 'text' && i.text.startsWith('What happened: '))
    )
    .map(i => i.id)
}

/**
 * Build the "What happened" board for a change: from findings a chat wrote, or by asking the model
 * once. The first build makes the board; later builds replace what a build placed, in one undo
 * step, keeping the person's own notes and the drills that point at the board.
 */
export async function buildWhatHappened(
  deps: { boards: BoardStore; evidence: EvidenceStore; runner?: ModelRunner; home?: string },
  changeId: string,
  options: { findings?: unknown; signal?: AbortSignal; onProgress?: (text: string) => void } = {}
): Promise<{ board: Board; findings: Findings; inferred: number; cited: number }> {
  const change = deps.evidence.change(changeId)
  const { pack, areas, map: coChange, records } = packFor(deps.evidence, changeId)
  if (records.length === 0) throw new Error('Collect evidence for this change first.')
  // Best effort: without a repo or a readable last commit, the board simply has no scanned dependents.
  const dependents = await dependentsOf(deps.evidence, change, records, deps.home ?? dataHome()).catch(() => null)
  const map = withImports(coChange, dependents?.links ?? [])
  let findings: Findings
  if (options.findings !== undefined) findings = normalizeFindings(options.findings, pack, areas)
  else if (deps.runner) findings = await synthesizeInPasses(deps.runner, records, areas, change.name, { dependents: dependents?.prompt || undefined, signal: options.signal, onProgress: options.onProgress })
  else throw new Error('No findings and no model to write them.')
  findings.sequences = await anchorSequences(deps.evidence, change, records, findings.sequences, deps.home ?? dataHome()).catch(() => findings.sequences)
  findings.lifecycles = await anchorLifecycles(deps.evidence, change, records, findings.lifecycles, deps.home ?? dataHome()).catch(() => findings.lifecycles)
  const items = layoutWhatHappened(change.name, map, episodes(records), findings, dependents?.cards ?? [], records)

  let board: Board
  const existing = change.board ? deps.boards.findBoard(change.board) : null
  if (existing) {
    const stale = builtItems(existing)
    deps.boards.apply(existing.id, [...stale.map(id => ({ op: 'del' as const, id })), ...items.map(item => ({ op: 'put' as const, item }))], { actor: 'claude', label: 'Explained again' })
    board = deps.boards.getBoard(existing.id)
  } else {
    board = deps.boards.createBoard({ name: `What happened: ${change.name}`, layout: 'free' }, items, 'claude')
    deps.evidence.updateChange(changeId, { board: board.id })
  }
  const cards = board.items.filter(i => i.kind === 'card' && i.role && BUILT_ROLES.has(i.role))
  const inferred = cards.filter(c => c.kind === 'card' && !c.evidence?.length).length
  return { board, findings, inferred, cited: cards.length - inferred }
}
