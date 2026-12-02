import type { EvidenceStore } from '../evidence/store.ts'
import type { EvidenceRecord } from '../evidence/types.ts'
import { GAP } from '../geometry.ts'
import { uid } from '../ids.ts'
import type { ModelRunner } from '../model.ts'
import type { BoardStore } from '../store.ts'
import type { Board, CardRole, ItemData, NoteColor } from '../types.ts'
import { changeMap, episodes, type ChangeMap, type Episode } from './analyze.ts'
import { normalizeFindings, synthesize, type Findings } from './findings.ts'
import { buildPack, type EvidencePack } from './pack.ts'

type Placed = ItemData & { id: string }
type Card = { title: string; body: string; role: CardRole; evidence: string[]; area?: string; key?: string }

const CARD_W = 340
const HEAD = 64

/** Roughly how tall a card must be to show its body without scrolling. */
function cardHeight(card: Card): number {
  const lines = card.body.split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 44)), 0)
  return Math.min(480, Math.max(130, 70 + lines * 19))
}

/** A titled section: cards in rows of `cols`. Returns its items, size and the id each card got. */
function section(title: string, color: NoteColor, cards: Card[], cols: number, x: number, y: number): { items: Placed[]; w: number; h: number; ids: Map<string, string>; group: string } {
  const group = uid('i')
  const ids = new Map<string, string>()
  const items: Placed[] = []
  const used = Math.max(1, Math.min(cols, cards.length))
  let rowY = y + HEAD
  for (let start = 0; start < cards.length; start += cols) {
    const row = cards.slice(start, start + cols)
    const rowH = Math.max(...row.map(cardHeight))
    row.forEach((card, i) => {
      const id = uid('i')
      if (card.key) ids.set(card.key, id)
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
        x: x + GAP + i * (CARD_W + GAP),
        y: rowY,
        w: CARD_W,
        h: rowH
      })
    })
    rowY += rowH + GAP
  }
  const w = GAP * 2 + used * CARD_W + (used - 1) * GAP
  const h = Math.max(rowY - y, HEAD + 80)
  items.unshift({ id: group, kind: 'group', title, color, x, y, w, h })
  return { items, w, h, ids, group }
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

/** Lay a "What happened" board out from the analysis and the findings. Top-left at (0, 0). */
export function layoutWhatHappened(changeName: string, map: ChangeMap, timeline: Episode[], findings: Findings): Placed[] {
  const out: Placed[] = [{ id: uid('i'), kind: 'text', text: `What happened: ${changeName}`, size: 'title', x: 0, y: -120 }]
  let y = 0
  const place = (s: ReturnType<typeof section>) => {
    out.push(...s.items)
    return s
  }

  const summary = place(
    section('Summary', 'yellow', [{ title: 'In short', body: findings.summary || 'No summary was written.', role: 'summary', evidence: findings.summaryEvidence }], 1, 0, y)
  )
  y += summary.h + GAP * 3

  if (map.areas.length) {
    const areas = place(section(`Change map${map.otherFiles ? ` (and ${plural(map.otherFiles, 'file')} elsewhere)` : ''}`, 'blue', areaCards(map, findings), 4, 0, y))
    for (const c of map.connections) {
      const from = areas.ids.get(c.from)
      const to = areas.ids.get(c.to)
      if (from && to) out.push({ id: uid('i'), kind: 'arrow', from, to, label: `changed together ×${c.commits}` })
    }
    y += areas.h + GAP * 3
  }

  if (findings.decisions.length) {
    const cards: Card[] = findings.decisions.map(d => ({
      title: d.title,
      body: [
        `Decided: ${d.decided}`,
        `Considered: ${d.alternatives.length ? d.alternatives.join('; ') : 'no alternatives recorded'}`,
        `Why: ${d.why || 'not recorded'}`,
        `Trade-offs: ${d.tradeoffs.length ? d.tradeoffs.join('; ') : 'none recorded'}`
      ].join('\n'),
      role: 'decision',
      area: d.area,
      evidence: d.evidence
    }))
    y += place(section('Decisions', 'purple', cards, 3, 0, y)).h + GAP * 3
  }

  const invariants: Card[] = findings.invariants.map(i => ({ title: i.title, body: `Relies on: ${i.reliesOn}\nBreaks if: ${i.breaksIf || 'not recorded'}`, role: 'invariant', area: i.area, evidence: i.evidence }))
  const risks: Card[] = findings.risks.map(r => ({ title: `${KIND_LABEL[r.kind]}: ${r.title}`, body: r.detail || r.title, role: r.kind, area: r.area, evidence: r.evidence }))
  let rowH = 0
  let x = 0
  if (invariants.length) {
    const s = place(section('Invariants and contracts', 'green', invariants, 2, x, y))
    x += s.w + GAP * 3
    rowH = s.h
  }
  if (risks.length) rowH = Math.max(rowH, place(section('Risks, loose ends and follow-ups', 'pink', risks, 2, x, y)).h)
  if (rowH) y += rowH + GAP * 3

  if (findings.planVsActual.length) {
    const cards: Card[] = findings.planVsActual.map(p => ({
      title: STATUS_LABEL[p.status],
      body: [`Planned: ${p.planned || '(not in the plan)'}`, `Actual: ${p.actual || '(not done)'}`, p.why ? `Why: ${p.why}` : ''].filter(Boolean).join('\n'),
      role: 'plan',
      evidence: p.evidence
    }))
    y += place(section('Plan vs. actual', 'peach', cards, 3, 0, y)).h + GAP * 3
  }

  if (timeline.length) {
    const cards: Card[] = timeline.map((e, i) => ({ key: String(i), title: e.label, body: e.lines.join('\n') || 'Activity', role: 'timeline', evidence: e.evidence }))
    const s = place(section('Timeline', 'yellow', cards, Math.min(5, cards.length), 0, y))
    for (let i = 1; i < cards.length; i += 1) {
      const from = s.ids.get(String(i - 1))
      const to = s.ids.get(String(i))
      if (from && to) out.push({ id: uid('i'), kind: 'arrow', from, to })
    }
  }
  return out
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

/**
 * Build the "What happened" board for a change: from findings a chat wrote, or by asking the model
 * once. Each build makes a new board and points the change at it; earlier ones stay as they were.
 */
export async function buildWhatHappened(
  deps: { boards: BoardStore; evidence: EvidenceStore; runner?: ModelRunner },
  changeId: string,
  options: { findings?: unknown; signal?: AbortSignal } = {}
): Promise<{ board: Board; findings: Findings; inferred: number; cited: number }> {
  const change = deps.evidence.change(changeId)
  const { pack, areas, map, records } = packFor(deps.evidence, changeId)
  if (records.length === 0) throw new Error('Collect evidence for this change first.')
  let findings: Findings
  if (options.findings !== undefined) findings = normalizeFindings(options.findings, pack, areas)
  else if (deps.runner) findings = await synthesize(deps.runner, pack, areas, change.name, options.signal)
  else throw new Error('No findings and no model to write them.')
  const items = layoutWhatHappened(change.name, map, episodes(records), findings)
  const board = deps.boards.createBoard({ name: `What happened: ${change.name}`, layout: 'free' }, items, 'claude')
  deps.evidence.updateChange(changeId, { board: board.id })
  const cards = board.items.filter(i => i.kind === 'card')
  const inferred = cards.filter(c => c.kind === 'card' && !c.evidence?.length).length
  return { board, findings, inferred, cited: cards.length - inferred }
}
