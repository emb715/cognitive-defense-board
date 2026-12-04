import type { EvidenceRecord } from '../evidence/types.ts'
import { areaOf } from '../whathappened/analyze.ts'

/**
 * Before and after, from the real diffs: the most-changed source files of a change, each hunk laid
 * out side by side (old on the left, new on the right). No model writes any of it; every file
 * cites the file_change record its patch came from.
 */

export type Side = { n: number; text: string; changed: boolean }
/** One row of a split diff. A changed row may have only one side (a pure removal or addition). */
export type DiffRow = { old?: Side; new?: Side }
export type Hunk = { header: string; rows: DiffRow[]; cut: boolean }
export type FileDiff = { path: string; area: string; status: string; additions: number; deletions: number; commit: string; record: string; hunks: Hunk[]; more: number }

const SKIP = /(^|\/)(tests?|specs?|__tests__|e2e|fixtures?|vendor|dist|build|node_modules)(\/|$)|\.(lock|min\.js|map|snap|svg|png|jpg|csv)$|(^|\/)(package-lock\.json|Cargo\.lock|yarn\.lock|pnpm-lock\.yaml)$/i
const DOC = /\.(md|txt|rst|adoc)$/i

/** Parse a unified diff into split-view hunks. Unpaired removals and additions take one side each. */
export function splitHunks(patch: string, maxHunks = 3, maxRows = 40): { hunks: Hunk[]; more: number } {
  const hunks: Hunk[] = []
  let total = 0
  let cur: Hunk | null = null
  let oldN = 0
  let newN = 0
  let dels: Side[] = []
  let adds: Side[] = []
  const flush = () => {
    if (!cur) return
    for (let i = 0; i < Math.max(dels.length, adds.length); i++) push({ old: dels[i], new: adds[i] })
    dels = []
    adds = []
  }
  const push = (row: DiffRow) => {
    if (!cur) return
    if (cur.rows.length >= maxRows) cur.cut = true
    else cur.rows.push(row)
  }
  for (const line of patch.split('\n')) {
    const head = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line)
    if (head) {
      flush()
      total++
      cur = hunks.length < maxHunks ? { header: line, rows: [], cut: false } : null
      if (cur) hunks.push(cur)
      oldN = Number(head[1])
      newN = Number(head[2])
      continue
    }
    if (line.startsWith('-')) dels.push({ n: oldN++, text: line.slice(1), changed: true })
    else if (line.startsWith('+')) adds.push({ n: newN++, text: line.slice(1), changed: true })
    else if (line.startsWith(' ')) {
      flush()
      push({ old: { n: oldN++, text: line.slice(1), changed: false }, new: { n: newN++, text: line.slice(1), changed: false } })
    }
  }
  flush()
  return { hunks, more: Math.max(0, total - hunks.length) }
}

/**
 * The files worth showing: modified source first, then new or deleted files, docs last; never tests,
 * lockfiles or assets; the newest patch of each path; most churn first within each.
 */
export function diffsOf(records: EvidenceRecord[], max = 6): FileDiff[] {
  const commits = new Map(records.filter(r => r.kind === 'commit').map(r => [String(r.meta.sha ?? ''), r.title]))
  const latest = new Map<string, EvidenceRecord>()
  for (const r of records.filter(r => r.kind === 'file_change').sort((a, b) => a.at - b.at)) {
    const path = String(r.meta.path ?? '')
    if (!path || SKIP.test(path) || !r.text || !r.text.includes('@@')) continue
    latest.set(path, r)
  }
  const churn = (r: EvidenceRecord) => Number(r.meta.additions ?? 0) + Number(r.meta.deletions ?? 0)
  // Before and after needs a before: modified files first, then new or deleted ones, docs last.
  const rank = (r: EvidenceRecord) => (DOC.test(String(r.meta.path)) ? 2 : r.meta.status === 'A' || r.meta.status === 'D' ? 1 : 0)
  const ranked = [...latest.values()].sort((a, b) => rank(a) - rank(b) || churn(b) - churn(a))
  return ranked.slice(0, max).map(r => {
    const path = String(r.meta.path)
    const { hunks, more } = splitHunks(r.text)
    return {
      path,
      area: areaOf(path),
      status: String(r.meta.status ?? 'M'),
      additions: Number(r.meta.additions ?? 0),
      deletions: Number(r.meta.deletions ?? 0),
      commit: commits.get(String(r.meta.sha ?? '')) ?? String(r.meta.sha ?? '').slice(0, 7),
      record: r.id,
      hunks,
      more
    }
  })
}

const STATUS_WORD: Record<string, string> = { A: 'new file', D: 'deleted', R: 'renamed', M: 'modified' }

/**
 * A diff as a board card's body: a summary line, then the hunks as unified diff lines, kept under
 * `limit` characters; a cut says so. `splitHunks` reads it back.
 */
export function diffCardBody(d: FileDiff, limit = 3800): string {
  const out = [`${STATUS_WORD[d.status] ?? 'modified'} · +${d.additions} −${d.deletions} · ${d.commit}`]
  let size = out[0]!.length
  let cut = d.more > 0 || d.hunks.some(h => h.cut)
  const add = (line: string) => {
    if (size + line.length + 1 > limit) return false
    out.push(line)
    size += line.length + 1
    return true
  }
  done: for (const h of d.hunks) {
    if (!add(h.header)) {
      cut = true
      break
    }
    for (const r of h.rows) {
      const lines = r.old && r.new && !r.old.changed ? [` ${r.old.text}`] : [...(r.old ? [`-${r.old.text}`] : []), ...(r.new ? [`+${r.new.text}`] : [])]
      for (const line of lines) {
        if (!add(line)) {
          cut = true
          break done
        }
      }
    }
  }
  if (cut) out.push('… more in the commit')
  return out.join('\n')
}
