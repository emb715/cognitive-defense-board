import type { EvidenceRecord } from '../evidence/types.ts'

/**
 * The parts of "What happened" that need no model: which areas changed and how they connect,
 * and how the work went over time. Everything here cites the records it came from.
 */

const GENERIC = new Set(['src', 'lib', 'source', 'sources', 'main', 'internal', 'pkg', 'java', 'kotlin', 'scala', 'go'])
const CONTAINERS = new Set(['packages', 'apps', 'crates', 'services', 'modules', 'libs', 'plugins'])

/** The area a file belongs to: its first two meaningful folders (three inside a monorepo container). */
export function areaOf(path: string): string {
  const dirs = path.split('/').slice(0, -1).filter(d => d && !GENERIC.has(d.toLowerCase()))
  if (dirs.length === 0) return '(root)'
  const depth = CONTAINERS.has(dirs[0]!.toLowerCase()) ? 3 : 2
  return dirs.slice(0, depth).join('/')
}

export type Area = {
  name: string
  files: string[]
  added: string[]
  deleted: string[]
  renamed: Array<{ from: string; to: string }>
  commits: string[]
  additions: number
  deletions: number
  /** file_change and commit record ids, most churn first. */
  evidence: string[]
  firstAt: number
  lastAt: number
}

/**
 * Two changed areas that connect. `uses`: code in `from` imports a file of `to` (a real edge, read from
 * the code at the change's last commit). Otherwise they only changed in the same commits.
 */
export type Connection = { from: string; to: string; commits: number; evidence: string[]; uses?: number }

/** An import from one changed area into another: `from` imports `count` times from `to`. */
export type AreaLink = { from: string; to: string; count: number; evidence: string[] }

export type ChangeMap = { areas: Area[]; connections: Connection[]; otherFiles: number }

/** Areas by churn and the areas that changed in the same commits. At most `maxAreas`; the rest fold into "other". */
export function changeMap(records: EvidenceRecord[], maxAreas = 10): ChangeMap {
  const files = records.filter(r => r.kind === 'file_change')
  const byArea = new Map<string, Area>()
  const commitAreas = new Map<string, Set<string>>()
  for (const f of files) {
    const path = String(f.meta.path ?? '')
    if (!path) continue
    const name = areaOf(path)
    const sha = String(f.meta.sha ?? '')
    const area =
      byArea.get(name) ??
      ({ name, files: [], added: [], deleted: [], renamed: [], commits: [], additions: 0, deletions: 0, evidence: [], firstAt: f.at, lastAt: f.at } satisfies Area)
    byArea.set(name, area)
    if (!area.files.includes(path)) area.files.push(path)
    if (f.meta.status === 'A' && !area.added.includes(path)) area.added.push(path)
    if (f.meta.status === 'D' && !area.deleted.includes(path)) area.deleted.push(path)
    if (f.meta.status === 'R' && f.meta.oldPath) area.renamed.push({ from: String(f.meta.oldPath), to: path })
    if (sha && !area.commits.includes(sha)) area.commits.push(sha)
    area.additions += Number(f.meta.additions ?? 0)
    area.deletions += Number(f.meta.deletions ?? 0)
    area.evidence.push(f.id)
    area.firstAt = Math.min(area.firstAt, f.at)
    area.lastAt = Math.max(area.lastAt, f.at)
    if (sha) commitAreas.set(sha, (commitAreas.get(sha) ?? new Set()).add(name))
  }
  const churn = (a: Area) => a.additions + a.deletions
  const ranked = [...byArea.values()].sort((a, b) => churn(b) - churn(a) || a.name.localeCompare(b.name))
  const kept = ranked.slice(0, maxAreas)
  const keptNames = new Set(kept.map(a => a.name))
  const otherFiles = ranked.slice(maxAreas).reduce((n, a) => n + a.files.length, 0)
  for (const area of kept) {
    const fileChurn = new Map(files.map(f => [f.id, Number(f.meta.additions ?? 0) + Number(f.meta.deletions ?? 0)]))
    area.evidence.sort((a, b) => (fileChurn.get(b) ?? 0) - (fileChurn.get(a) ?? 0))
  }

  const pairs = new Map<string, Connection>()
  for (const [sha, names] of commitAreas) {
    const list = [...names].filter(n => keptNames.has(n)).sort()
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const key = `${list[i]}|${list[j]}`
        const pair = pairs.get(key) ?? { from: list[i]!, to: list[j]!, commits: 0, evidence: [] }
        pair.commits += 1
        const commit = records.find(r => r.kind === 'commit' && r.meta.sha === sha)
        if (commit && pair.evidence.length < 6) pair.evidence.push(commit.id)
        pairs.set(key, pair)
      }
    }
  }
  const connections = [...pairs.values()].sort((a, b) => b.commits - a.commits).slice(0, 16)
  return { areas: kept, connections, otherFiles }
}

/**
 * Put real import edges on the change map. An import between two kept areas becomes a `uses`
 * arrow pointing from the importer to what it imports; a pair that only changed together keeps
 * its co-change arrow. Co-change counts carry over onto the import edge.
 */
export function withImports(map: ChangeMap, links: AreaLink[]): ChangeMap {
  const kept = new Set(map.areas.map(a => a.name))
  const pair = (a: string, b: string) => [a, b].sort().join('|')
  const together = new Map(map.connections.map(c => [pair(c.from, c.to), c]))
  const used = new Set<string>()
  const uses: Connection[] = []
  for (const l of [...links].sort((a, b) => b.count - a.count)) {
    if (!kept.has(l.from) || !kept.has(l.to) || l.from === l.to) continue
    const co = together.get(pair(l.from, l.to))
    used.add(pair(l.from, l.to))
    uses.push({ from: l.from, to: l.to, uses: l.count, commits: co?.commits ?? 0, evidence: [...new Set([...l.evidence, ...(co?.evidence ?? [])])].slice(0, 8) })
  }
  const rest = map.connections.filter(c => !used.has(pair(c.from, c.to)))
  return { ...map, connections: [...uses, ...rest].slice(0, 16) }
}

/** The arrow label for a connection. */
export function connectionLabel(c: Connection): string {
  if (!c.uses) return `changed together ×${c.commits}`
  return `uses (${c.uses} import${c.uses === 1 ? '' : 's'})`
}

export type Episode = {
  label: string
  from: number
  to: number
  lines: string[]
  evidence: string[]
}

const dayKey = (at: number) => new Date(at).toISOString().slice(0, 10)

/** How the work went: one episode per day (per week when the span is long), each saying what happened in it. */
export function episodes(records: EvidenceRecord[], max = 10): Episode[] {
  const dated = records.filter(r => r.at > 0 && r.kind !== 'file_change' && r.kind !== 'blame' && r.kind !== 'ref' && r.kind !== 'dependent' && r.kind !== 'code' && r.source !== 'plan-board')
  if (dated.length === 0) return []
  const days = [...new Set(dated.map(r => dayKey(r.at)))].sort()
  const weekly = days.length > max
  const keyOf = (at: number) => {
    if (!weekly) return dayKey(at)
    const d = new Date(at)
    const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7)))
    return `week of ${monday.toISOString().slice(0, 10)}`
  }
  const groups = new Map<string, EvidenceRecord[]>()
  for (const r of dated.sort((a, b) => a.at - b.at)) groups.set(keyOf(r.at), [...(groups.get(keyOf(r.at)) ?? []), r])
  const out: Episode[] = []
  for (const [label, rs] of groups) {
    const sessions = new Set(rs.filter(r => r.ref.kind === 'session').map(r => (r.ref.kind === 'session' ? r.ref.sessionId : '')))
    const prompts = rs.filter(r => r.kind === 'session_message' && r.meta.role === 'user')
    const commits = rs.filter(r => r.kind === 'commit')
    const prs = rs.filter(r => r.kind === 'pr')
    const reviews = rs.filter(r => r.kind === 'review' || (r.kind === 'pr_comment' && r.meta.kind === 'review'))
    const failed = rs.filter(r => r.kind === 'check' && /fail|error|cancel|timed/i.test(String(r.meta.conclusion ?? '')))
    const lines: string[] = []
    if (sessions.size) lines.push(`${sessions.size} session${sessions.size > 1 ? 's' : ''}${prompts[0] ? `, starting with "${prompts[0].title.slice(0, 80)}"` : ''}`)
    if (commits.length) lines.push(`${commits.length} commit${commits.length > 1 ? 's' : ''}: ${commits.slice(0, 3).map(c => c.title).join('; ')}${commits.length > 3 ? '; …' : ''}`)
    for (const pr of prs.slice(0, 3)) lines.push(`${pr.meta.mergedAt ? 'Merged' : String(pr.meta.state ?? 'Opened').toLowerCase() === 'open' ? 'Opened' : 'Closed'} ${pr.title}`)
    if (prs.length > 3) lines.push(`and ${prs.length - 3} more PRs`)
    if (reviews.length) lines.push(`${reviews.length} review comment${reviews.length > 1 ? 's' : ''}`)
    if (failed.length) lines.push(`${failed.length} failed check${failed.length > 1 ? 's' : ''}: ${[...new Set(failed.map(f => String(f.meta.name)))].slice(0, 3).join(', ')}`)
    const evidence = [...prs, ...commits.slice(0, 4), ...prompts.slice(0, 2), ...failed.slice(0, 2)].map(r => r.id).slice(0, 10)
    out.push({ label, from: rs[0]!.at, to: rs.at(-1)!.at, lines, evidence })
  }
  return out
}
