import type { DatabaseSync } from 'node:sqlite'
import { cite, githubRepoFrom, type Citation } from '../evidence/provenance.ts'
import type { Change, EvidenceStore } from '../evidence/store.ts'
import type { EvidenceRecord } from '../evidence/types.ts'
import type { Board, CardItem, DefenseStatus, Item } from '../types.ts'
import { allRecords } from '../whathappened/build.ts'
import { changeMap, episodes, type Episode } from '../whathappened/analyze.ts'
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
  /** Whose reason a decision rests on, read from the card. */
  owner?: 'person' | 'reviewer' | 'agent' | 'unclear'
  evidence: Cited[]
  inferred: boolean
  latest?: { answer: string; grade: Grade; at: number }
}
export type AnswerSection = QuestionStanding & { names: string; redFlag: string; items: AnswerItem[] }
export type Diagram = { parts: Array<{ id: string; name: string; does: string }>; flows: Array<{ from: string; to: string; label: string }>; summary: string; evidence: Cited[] }

export type AnswerKey = {
  change: Pick<Change, 'id' | 'name' | 'scope' | 'collectedAt'>
  board: string
  readiness: number
  summary: { text: string; evidence: Cited[] }
  diagram: Diagram | null
  five: AnswerSection[]
  areas: AreaStanding[]
  impact: AnswerItem[]
  churn: Array<{ area: string; additions: number; deletions: number; files: number }>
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
          quote: session || r.kind === 'pr_comment' || r.kind === 'review' ? r.text.replace(/\s+/g, ' ').slice(0, 320) : r.kind === 'dependent' ? r.text : undefined,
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

  const cards = board.items.filter((i): i is Item & CardItem => i.kind === 'card')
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
        flows: flows.map(a => (a.kind === 'arrow' ? { from: a.from, to: a.to, label: a.label ?? '' } : { from: '', to: '', label: '' }))
      }
    : null

  const standings = defense.questionStandings(change.id, board)
  const five: AnswerSection[] = FIVE.map(kind => {
    const standing = standings.find(s => s.kind === kind)!
    const own = cards.filter(c => c.role && KIND_OF_ROLE[c.role] === kind)
    // How it works is one answer: the whole diagram.
    const items = kind === 'how_it_works' ? (lead ?? own[0] ? [item((lead ?? own[0])!, 'how_it_works')] : []) : own.map(c => item(c, c.role === 'invariant' ? 'what_breaks' : kind))
    return { ...standing, names: RUBRIC[kind].names, redFlag: RUBRIC[kind].redFlag, items }
  })

  const studyIds = [...new Set(cards.filter(c => c.role === 'study').flatMap(c => c.evidence ?? []))]
  const study = citeAll(studyIds)
  const map = changeMap(records)
  const summary = cards.find(c => c.role === 'summary')
  return {
    change: { id: change.id, name: change.name, scope: change.scope, collectedAt: change.collectedAt },
    board: board.id,
    readiness: DefenseStore.readiness(defense.standings(change.id, board), standings),
    summary: { text: summary?.body ?? '', evidence: citeAll(summary?.evidence) },
    diagram,
    five,
    areas: defense.standings(change.id, board),
    impact: cards.filter(c => c.role === 'impact').map(c => item(c)),
    churn: map.areas.map(a => ({ area: a.name, additions: a.additions, deletions: a.deletions, files: a.files.length })),
    risks: cards.filter(c => c.role === 'risk' || c.role === 'loose_end' || c.role === 'follow_up').map(c => item(c)),
    plan: cards.filter(c => c.role === 'plan').map(c => item(c)),
    timeline: episodes(records),
    study: { items: study, studied: study.filter(s => s.studied).length },
    drills: drills.map(d => ({ startedAt: d.startedAt, finishedAt: d.finishedAt, readiness: d.readiness, answered: d.answers.length, of: d.questions.length }))
  }
}
