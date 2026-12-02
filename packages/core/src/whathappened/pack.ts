import type { EvidenceRecord } from '../evidence/types.ts'
import { areaOf } from './analyze.ts'

/**
 * The evidence a model reads to explain a change, with a short handle per record (E1, E2, …) so
 * every claim it makes can cite exactly what it rests on. Deterministic: the same records always
 * get the same handles, so a chat can read the pack in one call and write findings in another.
 */
export type EvidencePack = { text: string; handles: Record<string, string>; included: number; omitted: number }

const BUDGET = {
  total: 90_000,
  pr: 1_600,
  comment: 400,
  commitBody: 600,
  patch: 1_200,
  patchFiles: 30,
  prompt: 900,
  assistant: 700,
  plan: 300
}

/** Words that mark the reasoning worth keeping from an assistant's long messages. */
const DECIDING = /\b(instead|rather than|because|trade-?off|decid|chose|choose|option|alternative|approach|downside|risk|invariant|assum|must|won't|can't|so that|why)\b/i

const cut = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit).trimEnd()} …` : text)
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()
const when = (at: number) => (at ? new Date(at).toISOString().slice(0, 16).replace('T', ' ') : '')

function priority(r: EvidenceRecord): number {
  switch (r.kind) {
    case 'pr':
    case 'review':
    case 'issue':
      return 0
    case 'pr_comment':
    case 'commit':
    case 'plan_item':
      return 1
    case 'session_message':
      return r.meta.role === 'user' ? 1 : DECIDING.test(r.text) ? 2 : 4
    case 'check':
      return /fail|error|cancel/i.test(String(r.meta.conclusion ?? '')) ? 2 : 5
    case 'file_change':
    case 'blame':
    case 'dependent':
    case 'code':
      return 3
    default:
      return 5
  }
}

function render(r: EvidenceRecord, handle: string, patchBudget: { left: number }): string {
  const head = `[${handle}] ${when(r.at)}`
  switch (r.kind) {
    case 'pr':
      return `${head} PR ${r.title} (${String(r.meta.state ?? '').toLowerCase()}, ${r.meta.head ?? ''} → ${r.meta.base ?? ''})\n${cut(r.text, BUDGET.pr)}`
    case 'review':
      return `${head} Review: ${r.title}\n${cut(r.text, BUDGET.comment)}`
    case 'pr_comment':
      return `${head} Comment: ${r.title}\n${cut(r.text, BUDGET.comment)}`
    case 'issue':
      return `${head} Issue ${r.title}\n${cut(r.text, BUDGET.pr)}`
    case 'check':
      return `${head} Check ${r.title}`
    case 'commit':
      return `${head} Commit ${String(r.meta.short ?? String(r.meta.sha ?? '').slice(0, 7))} ${r.title} (+${r.meta.additions ?? 0} −${r.meta.deletions ?? 0}, ${r.meta.files ?? 0} files)${r.text ? `\n${cut(r.text, BUDGET.commitBody)}` : ''}`
    case 'file_change': {
      const path = String(r.meta.path ?? '')
      const line = `${head} ${r.meta.status ?? 'M'} ${path} in ${String(r.meta.sha ?? '').slice(0, 7)} (+${r.meta.additions ?? 0} −${r.meta.deletions ?? 0}) [area ${areaOf(path)}]`
      if (patchBudget.left <= 0 || !r.text) return line
      patchBudget.left -= 1
      return `${line}\n${cut(r.text, BUDGET.patch)}`
    }
    case 'blame':
      return `${head} Before: ${r.title}`
    case 'session_message': {
      const who = r.meta.role === 'user' ? 'Person' : r.meta.role === 'unknown' || r.meta.speaker === 'unknown' ? 'Unknown speaker' : r.meta.role === 'tool' ? 'Tool output' : 'Assistant'
      const where = r.ref.kind === 'session' ? `${r.ref.source === 'claude-code' ? 'session' : 'transcript'} ${r.ref.sessionId.slice(0, 8)}` : ''
      return `${head} ${who} (${where}): ${cut(r.text, r.meta.role === 'user' ? BUDGET.prompt : BUDGET.assistant)}`
    }
    case 'session_tool':
      return `${head} Tool ${r.title}${r.meta.result === 'error' ? ' (failed)' : ''}`
    case 'plan_item':
      return `${head} Plan ${r.meta.item ?? 'item'}${r.meta.section ? ` in "${r.meta.section}"` : ''}: ${cut(oneLine(r.text || r.title), BUDGET.plan)}${r.meta.done ? ' (marked done)' : ''}`
    case 'ref':
      return `${head} Ref ${r.title}`
    case 'dependent':
      return `${head} Depends on the change: ${r.title}${r.text ? ` — ${r.text}` : ''}`
    case 'code':
      return `${head} Code ${r.title}: ${r.text}`
  }
}

type Prepared = { ordered: EvidenceRecord[]; handles: Record<string, string>; handleOf: Map<string, string>; candidates: EvidenceRecord[]; patched: Set<string> }

/** Handles for every record (time order), the records worth showing, and which files get patch excerpts. */
function prepare(records: EvidenceRecord[]): Prepared {
  const ordered = [...records].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))
  const handles: Record<string, string> = {}
  ordered.forEach((r, i) => (handles[`E${i + 1}`] = r.id))
  const handleOf = new Map(Object.entries(handles).map(([h, id]) => [id, h]))

  // Session tools are many and small: keep one per (session, edited file), the first.
  const seenEdits = new Set<string>()
  const candidates = ordered.filter(r => {
    if (r.kind !== 'session_tool') return true
    if (!r.meta.file || !/Edit|Write/.test(String(r.meta.tool))) return false
    const key = `${r.ref.kind === 'session' ? r.ref.sessionId : ''}|${r.meta.file}`
    if (seenEdits.has(key)) return false
    seenEdits.add(key)
    return true
  })

  // Files with the most churn get their patch excerpts.
  const patched = new Set(
    candidates
      .filter(r => r.kind === 'file_change')
      .sort((a, b) => Number(b.meta.additions ?? 0) + Number(b.meta.deletions ?? 0) - (Number(a.meta.additions ?? 0) + Number(a.meta.deletions ?? 0)))
      .slice(0, BUDGET.patchFiles)
      .map(r => r.id)
  )
  return { ordered, handles, handleOf, candidates, patched }
}

/** Build the pack: highest-value records first within the budget, then printed in time order. */
export function buildPack(records: EvidenceRecord[], budget = BUDGET.total): EvidencePack {
  const { ordered, handles, handleOf, candidates, patched } = prepare(records)
  const chosen = new Map<string, string>()
  let used = 0
  for (const r of [...candidates].sort((a, b) => priority(a) - priority(b) || a.at - b.at)) {
    const piece = render(r, handleOf.get(r.id)!, { left: patched.has(r.id) ? 1 : 0 })
    if (used + piece.length > budget) continue
    chosen.set(r.id, piece)
    used += piece.length + 1
  }
  const text = ordered.filter(r => chosen.has(r.id)).map(r => chosen.get(r.id)!).join('\n')
  return { text, handles, included: chosen.size, omitted: records.length - chosen.size }
}

/**
 * Every record, split into consecutive time slices that each fit the budget: what a long change
 * is read as when one pack would leave evidence out. All slices share one set of handles, so
 * notes from each slice cite the same E numbers. At most `maxSlices`; a change bigger than that
 * drops its lowest-value records evenly first, and says how many in `omitted`.
 */
export function slicePacks(records: EvidenceRecord[], budget = BUDGET.total, maxSlices = 6): EvidencePack[] {
  const { handles, handleOf, candidates, patched } = prepare(records)
  let pieces = candidates.map(r => ({ r, text: render(r, handleOf.get(r.id)!, { left: patched.has(r.id) ? 1 : 0 }) }))
  const size = (ps: typeof pieces) => ps.reduce((n, p) => n + p.text.length + 1, 0)
  // Too much even for every slice: drop the lowest-value pieces until it fits.
  const room = budget * maxSlices * 0.95
  if (size(pieces) > room) {
    const byValue = [...pieces].sort((a, b) => priority(a.r) - priority(b.r) || a.r.at - b.r.at)
    const keep = new Set<string>()
    let used = 0
    for (const p of byValue) {
      if (used + p.text.length + 1 > room) continue
      keep.add(p.r.id)
      used += p.text.length + 1
    }
    pieces = pieces.filter(p => keep.has(p.r.id))
  }
  const slices: Array<typeof pieces> = [[]]
  let used = 0
  for (const p of pieces) {
    const piece = p.text.length > budget ? { ...p, text: p.text.slice(0, budget - 2) + ' …' } : p
    if (used + piece.text.length + 1 > budget && slices.at(-1)!.length) {
      slices.push([])
      used = 0
    }
    slices.at(-1)!.push(piece)
    used += piece.text.length + 1
  }
  const omitted = records.length - pieces.length
  return slices.map(ps => ({ text: ps.map(p => p.text).join('\n'), handles, included: ps.length, omitted }))
}
