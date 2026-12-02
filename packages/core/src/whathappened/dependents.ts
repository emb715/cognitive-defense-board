import { snapshotAt, topFolders } from '../agents/snapshot.ts'
import type { Change, EvidenceStore } from '../evidence/store.ts'
import type { EvidenceRecord } from '../evidence/types.ts'
import { impactOf, type ChangedFile, type Dependent } from './impact.ts'

/**
 * System impact: code outside the change that depends on what it touched, found by scanning the
 * code at the change's last commit. Every dependent becomes an evidence record citing that commit
 * and file:line, so the impact cards meet the same provenance rule as every other card.
 *
 * Import edges (who imports a changed file) are reliable; symbol uses are whole-word text matches
 * and only hints, so they come second and never alone.
 */
export type ImpactCard = { title: string; body: string; area: string; evidence: string[] }
export type Dependents = { records: EvidenceRecord[]; cards: ImpactCard[]; prompt: string }

const MAX_AREAS = 6
const EXAMPLES = 4

export async function dependentsOf(evidence: EvidenceStore, change: Change, records: EvidenceRecord[], home: string): Promise<Dependents | null> {
  const repo = change.scope.repo
  if (!repo) return null
  const files = records.filter(r => r.kind === 'file_change')
  const last = records.filter(r => r.kind === 'commit').sort((a, b) => b.at - a.at)[0]
  const sha = last ? String(last.meta.sha ?? '') : ''
  if (!sha || files.length === 0) return null
  // The whole repo's source, not just the folders the change touched: dependents can be anywhere.
  const snap = await snapshotAt(repo, sha, await topFolders(repo, sha), home)
  if (!snap) return null

  // The newest change to each path matches the snapshot best.
  const latest = new Map<string, EvidenceRecord>()
  for (const f of [...files].sort((a, b) => a.at - b.at)) latest.set(String(f.meta.path), f)
  const changed: ChangedFile[] = [...latest.values()].map(f => ({
    path: String(f.meta.path),
    status: (['A', 'M', 'D', 'R'].includes(String(f.meta.status)) ? f.meta.status : 'M') as ChangedFile['status'],
    oldPath: typeof f.meta.oldPath === 'string' ? f.meta.oldPath : undefined,
    hunks: Array.isArray(f.meta.hunks) ? (f.meta.hunks as ChangedFile['hunks']) : [],
    evidence: f.id
  }))
  const report = await impactOf(snap.path, changed)
  const ownFiles = new Set(changed.map(c => c.path))

  const out: EvidenceRecord[] = []
  const recordFor = (d: Dependent, via: string, target: string) => {
    const id = `dep:${sha.slice(0, 12)}:${d.path}:${d.line}`
    if (!out.some(r => r.id === id)) {
      out.push({
        id,
        source: 'git',
        kind: 'dependent',
        at: last!.at,
        ref: { kind: 'commit', repo, sha, path: d.path, line: d.line },
        title: `${d.path}:${d.line} uses ${via}`,
        text: d.text,
        meta: { area: d.area, via, target }
      })
    }
    return id
  }

  const cards: ImpactCard[] = []
  const lines: string[] = []
  for (const area of report.areas.slice(0, MAX_AREAS)) {
    // Imports first: they are real edges. Symbol uses only fill in.
    const viaImport = report.importers.flatMap(i => i.importedBy.filter(d => d.area === area.area && !ownFiles.has(d.path)).map(d => ({ d, via: i.file.split('/').pop()!, target: i.evidence })))
    const viaSymbol = report.symbols.flatMap(s => s.usedBy.filter(d => d.area === area.area && !ownFiles.has(d.path)).map(d => ({ d, via: s.name, target: s.evidence })))
    const examples = [...viaImport, ...viaSymbol].slice(0, EXAMPLES)
    if (examples.length === 0) continue
    const ids = examples.map(e => recordFor(e.d, e.via, e.target))
    const targets = [...new Set(examples.map(e => e.target))]
    const imports = viaImport.length
    cards.push({
      title: area.area,
      area: area.area,
      body: [
        `${area.dependents} place${area.dependents === 1 ? '' : 's'} here depend on what the change touched${imports ? ` (${imports} by importing a changed file)` : ''}.`,
        `Through: ${area.via.join(', ')}`,
        ...examples.map(e => `• ${e.d.path}:${e.d.line}`),
        imports ? '' : 'Found by name only: check these are real uses.'
      ]
        .filter(Boolean)
        .join('\n'),
      evidence: [...ids, ...targets].slice(0, 12)
    })
    lines.push(`- ${area.area}: ${area.dependents} dependents through ${area.via.join(', ')}; e.g. ${examples.slice(0, 2).map(e => `${e.d.path}:${e.d.line}`).join(', ')}`)
  }
  if (cards.length === 0) return { records: [], cards: [], prompt: '' }
  evidence.addRecords(change.id, out)
  return { records: out, cards, prompt: lines.join('\n') }
}
