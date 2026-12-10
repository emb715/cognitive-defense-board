import type { DatabaseSync } from 'node:sqlite'
import { cite, githubRepoFrom, type Citation } from '../evidence/provenance.ts'
import type { Change, EvidenceStore } from '../evidence/store.ts'
import type { EvidenceRecord } from '../evidence/types.ts'
import type { Board, CardItem, DefenseStatus, Item } from '../types.ts'
import { allRecords } from '../whathappened/build.ts'
import { changeMap, episodes, type Episode } from '../whathappened/analyze.ts'
import { DATA_MODEL_TITLE, IMPACT_TITLE, OPTIONS_TITLE, RISK_TITLE, parseDataModel, parseLifecycle, parseSequence, type EntityInput, type LifecycleInput } from '../diagrams.ts'
import { THREAT_TITLE, parseContext, threatOf, type ContextInput, type ThreatInput } from '../context-diagrams.ts'
import { parseGlossary, type Term } from '../glossary.ts'
import { diffsOf, type FileDiff } from './diffs.ts'
import { DefenseStore, FIVE, RUBRIC, makeQuestions, type AreaStanding, type Grade, type QuestionKind, type QuestionStanding } from './defense.ts'

/**
 * The answers: for each of the five questions, what the board says (the model answer), the
 * evidence behind it with quotes of who said what, and the person's own latest answer and grade.
 * The answer key in the app and the defense brief are both drawn from this.
 */

export type Cited = Citation & { id: string; title: string; kind: string; source: string; at: number; quote?: string; speaker?: 'you' | 'Claude' | 'reviewer' | 'unknown'; studied: boolean }
export type Fields = Record<string, string>
export type AnswerItem = {
  /** The question a drill asks about this card. */
  question?: string
  prompt?: string
  area?: string
  title: string
  fields: Fields
  body: string
  status?: DefenseStatus
  /** The card's role (a risk, a loose end, a follow-up...). */
  role?: string
  /** Whose reason a decision rests on, read from the card. */
  owner?: 'person' | 'reviewer' | 'agent' | 'unclear'
  evidence: Cited[]
  inferred: boolean
  latest?: { answer: string; grade: Grade; at: number }
}
export type AnswerSection = QuestionStanding & { names: string; redFlag: string; items: AnswerItem[] }
export type SequenceStep = { n: number; from: string; to: string; label: string; path?: string; line?: number; code?: Cited }
export type SequenceView = { title: string; trigger: string; steps: SequenceStep[]; evidence: Cited[]; question?: string; latest?: AnswerItem['latest'] }
export type LifecycleView = Omit<LifecycleInput, 'transitions'> & { title: string; transitions: Array<LifecycleInput['transitions'][number] & { code?: Cited }>; evidence: Cited[]; question?: string; latest?: AnswerItem['latest'] }
export type RequirementView = { id: string; by: string; text: string; evidence: Cited[]; decisions: string[] }
export type Diagram = { parts: Array<{ id: string; name: string; does: string }>; flows: Array<{ from: string; to: string; label: string; evidence: Cited[] }>; summary: string; evidence: Cited[] }

/** The system context card, read back into its boxes. */
export type ContextView = ContextInput & { evidence: Cited[] }
/** The boundary cards as inputs crossing into trusted zones; each input's id is its card's. */
export type ThreatView = { inputs: ThreatInput[]; evidence: Cited[] }
export type GlossaryView = { terms: Term[]; evidence: Cited[] }

export type AnswerKey = {
  /** Readiness tracked for this change: without it the brief is a plain explainer, with no grades. */
  tracking: boolean
  change: Pick<Change, 'id' | 'name' | 'scope' | 'collectedAt'>
  board: string
  readiness: number
  summary: { text: string; evidence: Cited[] }
  diagram: Diagram | null
  /** Optional: answer keys built before these existed have none. */
  context?: ContextView | null
  threat?: ThreatView | null
  glossary?: GlossaryView | null
  sequences: SequenceView[]
  /** State diagrams, read back from the lifecycle cards. */
  lifecycles: LifecycleView[]
  /** The data model, when the data structure cards list fields or relations. */
  dataModel: EntityInput[] | null
  requirements: RequirementView[]
  /** Decisions that serve nothing that was asked for: the agent's own initiative. */
  unasked: string[]
  five: AnswerSection[]
  areas: AreaStanding[]
  impact: AnswerItem[]
  churn: Array<{ area: string; additions: number; deletions: number; files: number }>
  /** Before and after from the real diffs of the most-changed files. */
  diffs: Array<FileDiff & { evidence: Cited[] }>
  risks: AnswerItem[]
  plan: AnswerItem[]
  timeline: Episode[]
  study: { items: Cited[]; studied: number }
  drills: Array<{ startedAt: number; finishedAt: number | null; readiness: number | null; answered: number; of: number }>
}

const KIND_OF_ROLE: Partial<Record<CardItem['role'] & string, QuestionKind>> = {
  overview: 'how_it_works',
  decision: 'why_not',
  boundary: 'hostile',
  data: 'data_structure',
  failure: 'where_fails',
  invariant: 'where_fails'
}

/** Read a card's "Label: value" lines back into fields. */
export function fieldsOf(body: string): Fields {
  const out: Fields = {}
  for (const line of body.split('\n')) {
    const m = /^([A-Z][A-Za-z' .-]{1,30}):\s*(.*)$/.exec(line)
    if (m) out[m[1]!] = m[2]!
  }
  return out
}

const ownerOf = (body: string): AnswerItem['owner'] =>
  /Red flag: the agent picked it/.test(body) ? 'agent' : /Reason given by: you/.test(body) ? 'person' : /Reason given by: a reviewer/.test(body) ? 'reviewer' : 'unclear'

export function studiedOf(db: DatabaseSync, changeId: string): Set<string> {
  const rows = db.prepare(`select record from studied where change = ?`).all(changeId) as Array<{ record: string }>
  return new Set(rows.map(r => r.record))
}

export function markStudied(db: DatabaseSync, changeId: string, records: string[]): number {
  const insert = db.prepare(`insert or ignore into studied (change, record, at) values (?, ?, ?)`)
  let n = 0
  for (const id of records.slice(0, 200)) n += Number(insert.run(changeId, String(id).slice(0, 300), Date.now()).changes)
  db.prepare(`update meta set value = cast(value as integer) + 1 where key = 'clock'`).run()
  return n
}

export function answerKey(evidence: EvidenceStore, defense: DefenseStore, change: Change, board: Board): AnswerKey {
  const records = allRecords(evidence, change.id)
  const byId = new Map(records.map(r => [r.id, r]))
  const gh = githubRepoFrom(records)
  const studied = studiedOf(evidence.db, change.id)
  const citeAll = (ids: string[] = []): Cited[] =>
    ids
      .map(id => byId.get(id))
      .filter((r): r is EvidenceRecord => Boolean(r))
      .map(r => {
        const session = r.kind === 'session_message'
        const role = String(r.meta.role ?? '')
        return {
          ...cite(r.ref, gh),
          id: r.id,
          title: r.title,
          kind: r.kind,
          source: r.source,
          at: r.at,
          quote: session || r.kind === 'pr_comment' || r.kind === 'review' ? r.text.replace(/\s+/g, ' ').slice(0, 320) : r.kind === 'dependent' || r.kind === 'code' ? r.text : undefined,
          speaker: session ? (role === 'user' ? 'you' : role === 'assistant' ? 'Claude' : 'unknown') : r.kind === 'pr_comment' || r.kind === 'review' ? 'reviewer' : undefined,
          studied: studied.has(r.id)
        }
      })

  // The latest answer to each question, across every drill.
  const drills = defense.drills(change.id)
  const latest = new Map<string, { answer: string; grade: Grade; at: number }>()
  for (const d of drills) for (const a of d.answers) if (!latest.has(a.question) || latest.get(a.question)!.at < a.at) latest.set(a.question, a)
  const questions = makeQuestions(board, 200)
  const questionFor = (card: Item, kind: QuestionKind) => questions.find(q => q.card === card.id && q.kind === kind)
  /** Also count an answer to the same card from an older drill, whose question id differs only by drill. */
  const latestFor = (card: Item) => {
    const own = [...latest.entries()].filter(([q]) => q.startsWith(`q:${card.id}:`)).map(([, a]) => a)
    return own.sort((a, b) => b.at - a.at)[0]
  }

  // Diagram lead cards (the options matrix, the risk matrix) are drawn from the others, not answers themselves.
  const cards = board.items.filter((i): i is Item & CardItem => i.kind === 'card' && !(i.role === 'decision' && i.title === OPTIONS_TITLE) && !(i.role === 'risk' && i.title === RISK_TITLE))
  const item = (c: Item & CardItem, kind?: QuestionKind): AnswerItem => {
    const q = kind ? questionFor(c, kind) : undefined
    const ev = citeAll(c.evidence)
    return {
      question: q?.id,
      prompt: q?.prompt,
      area: c.area,
      title: c.title,
      fields: fieldsOf(c.body),
      body: c.body,
      status: c.status,
      role: c.role,
      owner: c.role === 'decision' ? ownerOf(c.body) : undefined,
      evidence: ev,
      inferred: ev.length === 0,
      latest: latestFor(c)
    }
  }

  const overview = cards.filter(c => c.role === 'overview')
  const lead = overview.find(c => c.title === 'How it works')
  const parts = overview.filter(c => c !== lead)
  const flows = board.items.filter(i => i.kind === 'arrow' && parts.some(p => p.id === i.from) && parts.some(p => p.id === i.to))
  const diagram: Diagram | null = parts.length
    ? {
        summary: lead?.body ?? '',
        evidence: citeAll([...new Set(overview.flatMap(c => c.evidence ?? []))]),
        parts: parts.map(p => ({ id: p.id, name: p.title, does: p.body.split('\nArea:')[0]! })),
        flows: flows.map(a => (a.kind === 'arrow' ? { from: a.from, to: a.to, label: a.label ?? '', evidence: citeAll(a.evidence) } : { from: '', to: '', label: '', evidence: [] }))
      }
    : null

  const standings = defense.questionStandings(change.id, board)
  const five: AnswerSection[] = FIVE.map(kind => {
    const standing = standings.find(s => s.kind === kind)!
    // Lead cards (the threat model, the data model) are drawn from the others, not one of them.
    const own = cards.filter(c => c.role && KIND_OF_ROLE[c.role] === kind && !(c.role === 'data' && c.title === DATA_MODEL_TITLE) && !(c.role === 'boundary' && c.title === THREAT_TITLE))
    // How it works is one answer: the whole diagram.
    const items = kind === 'how_it_works' ? (lead ?? own[0] ? [item((lead ?? own[0])!, 'how_it_works')] : []) : own.map(c => item(c, c.role === 'invariant' ? 'what_breaks' : kind))
    return { ...standing, names: RUBRIC[kind].names, redFlag: RUBRIC[kind].redFlag, items }
  })

  // Sequences: steps read back from the card, each matched to its code anchor.
  const sequences: SequenceView[] = cards
    .filter(c => c.role === 'sequence')
    .map(c => {
      const ev = citeAll(c.evidence)
      const parsed = parseSequence(c.body)
      const trigger = parsed.trigger
      const steps: SequenceStep[] = parsed.steps.map(st => ({ ...st, code: st.path && st.line ? ev.find(e => e.kind === 'code' && e.id.endsWith(`:${st.path}:${st.line}`)) : undefined }))
      const q = questionFor(c, 'data_flow')
      return { title: c.title, trigger, steps, evidence: ev.filter(e => e.kind !== 'code'), question: q?.prompt, latest: latestFor(c) }
    })

  // Lifecycles: transitions read back from the card, each matched to its code anchor.
  const lifecycles: LifecycleView[] = cards
    .filter(c => c.role === 'lifecycle')
    .map(c => {
      const ev = citeAll(c.evidence)
      const parsed = parseLifecycle(c.body)
      const transitions = parsed.transitions.map(t => ({ ...t, code: t.path && t.line ? ev.find(e => e.kind === 'code' && e.id.endsWith(`:${t.path}:${t.line}`)) : undefined }))
      const q = questionFor(c, 'data_flow')
      return { ...parsed, title: c.title, transitions, evidence: ev.filter(e => e.kind !== 'code'), question: q?.prompt, latest: latestFor(c) }
    })

  // The data model: every data structure card as an entity, relations matched to cards by name.
  const dataCards = cards.filter(c => c.role === 'data' && c.title !== DATA_MODEL_TITLE)
  const entities: EntityInput[] = dataCards.map(c => {
    const m = parseDataModel(c.body)
    const relations = m.relations.flatMap(r => {
      const to = dataCards.find(o => o.title.toLowerCase() === r.to.toLowerCase())
      return to ? [{ ...r, to: to.id }] : []
    })
    return { id: c.id, name: c.title, fields: m.fields, relations, note: fieldsOf(c.body).Shape }
  })
  const dataModel = entities.some(e => e.fields.length || e.relations.length) ? entities : null

  const decisionCards = cards.filter(c => c.role === 'decision')
  const requirements: RequirementView[] = cards
    .filter(c => c.role === 'requirement')
    .map(c => {
      const [id, ...by] = c.title.split(' · ')
      return { id: id!, by: by.join(' · '), text: c.body, evidence: citeAll(c.evidence), decisions: decisionCards.filter(d => (fieldsOf(d.body).Serves ?? '').split(/,\s*/).includes(id!)).map(d => d.title) }
    })
  const unasked = requirements.length ? decisionCards.filter(d => /^nothing that was asked for/i.test(fieldsOf(d.body).Serves ?? '')).map(d => d.title) : []

  const studyIds = [...new Set(cards.filter(c => c.role === 'study').flatMap(c => c.evidence ?? []))]
  const study = citeAll(studyIds)
  const map = changeMap(records)
  const summary = cards.find(c => c.role === 'summary')
  const contextCard = cards.find(c => c.role === 'context')
  const parsedContext = contextCard ? parseContext(contextCard.body) : null
  const boundaries = cards.filter(c => c.role === 'boundary' && c.title !== THREAT_TITLE)
  const inputs = boundaries.map(threatOf).filter((t): t is ThreatInput => t !== null)
  const glossaryCard = cards.find(c => c.role === 'glossary')
  const terms = glossaryCard ? parseGlossary(glossaryCard.body) : []
  return {
    change: { id: change.id, name: change.name, scope: change.scope, collectedAt: change.collectedAt },
    board: board.id,
    tracking: defense.enabled(change.id),
    readiness: DefenseStore.readiness(defense.standings(change.id, board), standings),
    summary: { text: summary?.body ?? '', evidence: citeAll(summary?.evidence) },
    diagram,
    context: parsedContext ? { ...parsedContext, evidence: citeAll(contextCard!.evidence) } : null,
    threat: inputs.length ? { inputs, evidence: citeAll([...new Set(boundaries.flatMap(b => b.evidence ?? []))]) } : null,
    glossary: terms.length ? { terms, evidence: citeAll(glossaryCard!.evidence) } : null,
    sequences,
    lifecycles,
    dataModel,
    requirements,
    unasked,
    five,
    areas: defense.standings(change.id, board),
    impact: cards.filter(c => c.role === 'impact' && c.title !== IMPACT_TITLE).map(c => item(c)),
    churn: map.areas.map(a => ({ area: a.name, additions: a.additions, deletions: a.deletions, files: a.files.length })),
    diffs: diffsOf(records).map(d => ({ ...d, evidence: citeAll([d.record]) })),
    risks: cards.filter(c => c.role === 'risk' || c.role === 'loose_end' || c.role === 'follow_up').map(c => item(c)),
    plan: cards.filter(c => c.role === 'plan').map(c => item(c)),
    timeline: episodes(records),
    study: { items: study, studied: study.filter(s => s.studied).length },
    drills: drills.map(d => ({ startedAt: d.startedAt, finishedAt: d.finishedAt, readiness: d.readiness, answered: d.answers.length, of: d.questions.length }))
  }
}
