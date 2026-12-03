import { snapshotAt, topFolders } from '../agents/snapshot.ts'
import type { Change, EvidenceStore } from '../evidence/store.ts'
import type { EvidenceRecord } from '../evidence/types.ts'
import { areaOf, type AreaLink } from './analyze.ts'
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
/** `links`: imports between the change's own areas, for the change map's arrows. */
export type Dependents = { records: EvidenceRecord[]; cards: ImpactCard[]; prompt: string; links: AreaLink[] }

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
    // Which changed areas these depend on, counted over every use found (not just the examples).
    const into = new Map<string, number>()
    for (const i of report.importers) for (const d of i.importedBy) if (d.area === area.area && !ownFiles.has(d.path)) into.set(areaOf(i.file), (into.get(areaOf(i.file)) ?? 0) + 1)
    for (const sym of report.symbols) for (const d of sym.usedBy) if (d.area === area.area && !ownFiles.has(d.path)) into.set(areaOf(sym.path), (into.get(areaOf(sym.path)) ?? 0) + 1)
    const intoLine = [...into].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([a, n]) => `${a} (${n})`).join(', ')
    cards.push({
      title: area.area,
      area: area.area,
      body: [
        `${area.dependents} place${area.dependents === 1 ? '' : 's'} here depend on what the change touched${imports ? ` (${imports} by importing a changed file)` : ''}.`,
        `Through: ${area.via.join(', ')}`,
        intoLine ? `Into: ${intoLine}` : '',
        ...examples.map(e => `• ${e.d.path}:${e.d.line}`),
        imports ? '' : 'Found by name only: check these are real uses.'
      ]
        .filter(Boolean)
        .join('\n'),
      evidence: [...ids, ...targets].slice(0, 12)
    })
    lines.push(`- ${area.area}: ${area.dependents} dependents through ${area.via.join(', ')}; e.g. ${examples.slice(0, 2).map(e => `${e.d.path}:${e.d.line}`).join(', ')}`)
  }

  // Imports between the change's own areas: how the changed parts connect, not just that they changed together.
  const links = new Map<string, AreaLink>()
  for (const i of report.importers) {
    const to = areaOf(i.file)
    for (const d of i.importedBy) {
      if (!ownFiles.has(d.path)) continue
      const from = areaOf(d.path)
      if (from === to) continue
      const key = `${from}|${to}`
      const link = links.get(key) ?? { from, to, count: 0, evidence: [] }
      link.count += 1
      if (link.evidence.length < 4) link.evidence.push(recordFor(d, i.file.split('/').pop()!, i.evidence))
      if (i.evidence && !link.evidence.includes(i.evidence) && link.evidence.length < 6) link.evidence.push(i.evidence)
      links.set(key, link)
    }
  }
  const linked = [...links.values()].sort((a, b) => b.count - a.count)
  if (linked.length) lines.push('', 'Changed areas that import each other (importer → imported):', ...linked.slice(0, 12).map(l => `- ${l.from} → ${l.to}: ${l.count} import${l.count === 1 ? '' : 's'}`))

  if (out.length) evidence.addRecords(change.id, out)
  return { records: out, cards, prompt: lines.join('\n').trim(), links: linked }
}
