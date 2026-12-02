import type { DatabaseSync } from 'node:sqlite'
import { uid } from '../ids.ts'
import { clean, InvalidChange } from '../sanitize.ts'
import { NotFound } from '../store.ts'
import { redact, redactDeep, type RedactionHit } from './redact.ts'
import { EVIDENCE_LIMITS, type ChangeScope, type Collected, type EvidenceLink, type EvidenceRecord, type RecordKind, type SourceKind } from './types.ts'

export type Change = {
  id: string
  name: string
  scope: ChangeScope
  createdAt: number
  updatedAt: number
  collectedAt: number | null
  warnings: string[]
  /** The "What happened" board built for this change, once there is one. */
  board: string | null
}

export type ChangeSummary = Change & { counts: Partial<Record<SourceKind, number>> }

type ChangeRow = { id: string; name: string; scope: string; created_at: number; updated_at: number; collected_at: number | null; warnings: string; board: string | null }
type RecordRow = { id: string; source: string; kind: string; at: number; ref: string; title: string; text: string; meta: string; redactions: number }

const toRecord = (row: RecordRow): EvidenceRecord & { redactions: number } => ({
  id: row.id,
  source: row.source as SourceKind,
  kind: row.kind as RecordKind,
  at: row.at,
  ref: JSON.parse(row.ref),
  title: row.title,
  text: row.text,
  meta: JSON.parse(row.meta),
  redactions: row.redactions
})

/** Keep only the scope fields we understand, trimmed. */
export function cleanScope(raw: unknown): ChangeScope {
  const s = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const strings = (v: unknown, limit = 200) => (Array.isArray(v) ? v.map(x => clean(x, limit)).filter(Boolean).slice(0, 200) : undefined)
  const date = (v: unknown) => {
    const text = clean(v, 40)
    return text && !Number.isNaN(Date.parse(text)) ? text : undefined
  }
  const commits = s.commits && typeof s.commits === 'object' ? (s.commits as Record<string, unknown>) : undefined
  const branch = s.branch && typeof s.branch === 'object' ? (s.branch as Record<string, unknown>) : undefined
  const scope: ChangeScope = {
    repo: clean(s.repo, 500) || undefined,
    commits: commits ? { range: clean(commits.range, 200) || undefined, shas: strings(commits.shas, 64) } : undefined,
    branch: branch && clean(branch.name, 200) ? { name: clean(branch.name, 200), base: clean(branch.base, 200) || undefined } : undefined,
    prs: Array.isArray(s.prs) ? [...new Set(s.prs.map(Number).filter(n => Number.isInteger(n) && n > 0))].slice(0, EVIDENCE_LIMITS.prs) : undefined,
    since: date(s.since),
    until: date(s.until),
    sessions: strings(s.sessions, 80),
    transcripts: strings(s.transcripts, 80),
    planBoard: clean(s.planBoard, 80) || undefined,
    paths: strings(s.paths, 300)
  }
  if (scope.commits && !scope.commits.range && !scope.commits.shas?.length) delete scope.commits
  return JSON.parse(JSON.stringify(scope)) as ChangeScope
}

/** True when the scope names anything to collect. */
export const scopeIsEmpty = (scope: ChangeScope) =>
  !scope.commits && !scope.branch && !scope.prs?.length && !scope.since && !scope.until && !scope.sessions?.length && !scope.transcripts?.length && !scope.planBoard

/**
 * Changes, the evidence records they cover, the links between records, and pasted transcripts.
 * Every record and transcript passes through redaction on its way in.
 */
export class EvidenceStore {
  readonly db: DatabaseSync

  constructor(db: DatabaseSync) {
    this.db = db
  }

  private tick(): void {
    this.db.prepare(`update meta set value = cast(value as integer) + 1 where key = 'clock'`).run()
  }

  private tx<T>(work: () => T): T {
    this.db.exec('begin immediate')
    try {
      const out = work()
      this.db.exec('commit')
      return out
    } catch (error) {
      this.db.exec('rollback')
      throw error
    }
  }

  // --- changes -----------------------------------------------------------------------------------

  private toChange(row: ChangeRow): Change {
    return {
      id: row.id,
      name: row.name,
      scope: JSON.parse(row.scope),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      collectedAt: row.collected_at,
      warnings: JSON.parse(row.warnings),
      board: row.board
    }
  }

  createChange(name: string, scope: ChangeScope): Change {
    const clean_ = cleanScope(scope)
    if (scopeIsEmpty(clean_)) throw new InvalidChange('say what the change covers: sessions, commits, a branch, PRs, dates or a transcript')
    const id = uid('c')
    const now = Date.now()
    this.db
      .prepare(`insert into changes (id, name, scope, created_at, updated_at) values (?, ?, ?, ?, ?)`)
      .run(id, clean(name, 120) || 'Untitled change', JSON.stringify(clean_), now, now)
    this.tick()
    return this.change(id)
  }

  updateChange(id: string, fields: { name?: string; scope?: ChangeScope; board?: string | null }): Change {
    const current = this.change(id)
    const scope = fields.scope ? cleanScope(fields.scope) : current.scope
    if (scopeIsEmpty(scope)) throw new InvalidChange('a change needs a scope')
    this.db
      .prepare(`update changes set name = ?, scope = ?, board = ?, updated_at = ? where id = ?`)
      .run(fields.name !== undefined ? clean(fields.name, 120) || current.name : current.name, JSON.stringify(scope), fields.board !== undefined ? fields.board : current.board, Date.now(), id)
    this.tick()
    return this.change(id)
  }

  change(id: string): Change {
    const row = this.db.prepare(`select * from changes where id = ?`).get(id) as ChangeRow | undefined
    if (!row) throw new NotFound(`no change ${id}`)
    return this.toChange(row)
  }

  /** By id, else by name: exact (any case) before a unique prefix. */
  findChange(ref: string): Change | null {
    const wanted = ref.trim()
    if (!wanted) return null
    const byId = this.db.prepare(`select * from changes where id = ?`).get(wanted) as ChangeRow | undefined
    if (byId) return this.toChange(byId)
    const all = this.db.prepare(`select * from changes`).all() as ChangeRow[]
    const low = wanted.toLowerCase()
    const exact = all.find(c => c.name.toLowerCase() === low)
    if (exact) return this.toChange(exact)
    const starts = all.filter(c => c.name.toLowerCase().startsWith(low))
    return starts.length === 1 ? this.toChange(starts[0]!) : null
  }

  /** The change a "What happened" board was built for, if any. */
  changeForBoard(boardId: string): Change | null {
    const row = this.db.prepare(`select * from changes where board = ? order by updated_at desc limit 1`).get(boardId) as ChangeRow | undefined
    return row ? this.toChange(row) : null
  }

  listChanges(): ChangeSummary[] {
    const rows = this.db.prepare(`select * from changes order by updated_at desc`).all() as ChangeRow[]
    const counts = this.db
      .prepare(`select cr.change as change, r.source as source, count(*) as n from change_records cr join records r on r.id = cr.record group by cr.change, r.source`)
      .all() as Array<{ change: string; source: string; n: number }>
    return rows.map(row => ({
      ...this.toChange(row),
      counts: Object.fromEntries(counts.filter(c => c.change === row.id).map(c => [c.source, c.n]))
    }))
  }

  deleteChange(id: string): void {
    this.change(id)
    this.db.prepare(`delete from changes where id = ?`).run(id)
    this.tick()
  }

  // --- records -----------------------------------------------------------------------------------

  /**
   * Replace what a change covers with freshly collected evidence. Records are shared across
   * changes and updated in place; links whose ends are both known are kept.
   */
  /** Add records to a change without dropping what it already covers (derived evidence, such as dependents). */
  addRecords(changeId: string, records: EvidenceRecord[]): number {
    this.change(changeId)
    return this.tx(() => {
      const now = Date.now()
      let redactions = 0
      for (const record of records) redactions += this.upsert(record, now)
      const link = this.db.prepare(`insert or ignore into change_records (change, record) values (?, ?)`)
      for (const record of records) link.run(changeId, record.id)
      this.tick()
      return redactions
    })
  }

  /** Store one record, secrets stripped first. Returns how many were stripped. */
  private upsert(record: EvidenceRecord, now: number): number {
    const hits: RedactionHit[] = []
    const title = redact(clean(record.title, EVIDENCE_LIMITS.title))
    const text = redact(String(record.text ?? '').slice(0, EVIDENCE_LIMITS.text))
    const meta = redactDeep(record.meta ?? {}, hits)
    const ref = redactDeep(record.ref, hits)
    const count = title.hits.length + text.hits.length + hits.length
    this.db
      .prepare(
        `insert into records (id, source, kind, at, ref, title, text, meta, redactions, fetched_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         on conflict (id) do update set source = excluded.source, kind = excluded.kind, at = excluded.at, ref = excluded.ref, title = excluded.title,
           text = excluded.text, meta = excluded.meta, redactions = excluded.redactions, fetched_at = excluded.fetched_at`
      )
      .run(record.id, record.source, record.kind, Math.round(record.at) || 0, JSON.stringify(ref), title.text, text.text, JSON.stringify(meta), count, now)
    return count
  }

  saveCollected(changeId: string, collected: Collected[]): { records: number; links: number; redactions: number; warnings: string[] } {
    this.change(changeId)
    const records = new Map<string, EvidenceRecord>()
    for (const batch of collected) for (const record of batch.records) records.set(record.id, record)
    const links = collected.flatMap(c => c.links)
    const warnings = [...new Set(collected.flatMap(c => c.warnings))].slice(0, 100)
    let redactions = 0
    const now = Date.now()
    return this.tx(() => {
      for (const record of records.values()) redactions += this.upsert(record, now)
      this.db.prepare(`delete from change_records where change = ?`).run(changeId)
      const link = this.db.prepare(`insert or ignore into change_records (change, record) values (?, ?)`)
      for (const id of records.keys()) link.run(changeId, id)
      const insertLink = this.db.prepare(`insert or ignore into links (src, dst, why) values (?, ?, ?)`)
      const known = (id: string) => records.has(id) || Boolean(this.db.prepare(`select 1 from records where id = ?`).get(id))
      let linkCount = 0
      for (const l of links) {
        if (l.from !== l.to && known(l.from) && known(l.to)) {
          insertLink.run(l.from, l.to, l.why)
          linkCount += 1
        }
      }
      this.db.prepare(`update changes set collected_at = ?, warnings = ?, updated_at = ? where id = ?`).run(now, JSON.stringify(warnings), now, changeId)
      this.tick()
      return { records: records.size, links: linkCount, redactions, warnings }
    })
  }

  records(ids: string[]): Array<EvidenceRecord & { redactions: number }> {
    if (ids.length === 0) return []
    const unique = [...new Set(ids)].slice(0, 500)
    const rows = this.db.prepare(`select * from records where id in (${unique.map(() => '?').join(',')})`).all(...unique) as RecordRow[]
    const byId = new Map(rows.map(r => [r.id, toRecord(r)]))
    return unique.map(id => byId.get(id)).filter((r): r is EvidenceRecord & { redactions: number } => Boolean(r))
  }

  /** A change's records in time order, optionally filtered, paged. */
  timeline(
    changeId: string,
    options: { sources?: SourceKind[]; kinds?: RecordKind[]; query?: string; limit?: number; offset?: number } = {}
  ): { total: number; records: Array<EvidenceRecord & { redactions: number }> } {
    this.change(changeId)
    const where = ['cr.change = ?']
    const args: Array<string | number> = [changeId]
    if (options.sources?.length) {
      where.push(`r.source in (${options.sources.map(() => '?').join(',')})`)
      args.push(...options.sources)
    }
    if (options.kinds?.length) {
      where.push(`r.kind in (${options.kinds.map(() => '?').join(',')})`)
      args.push(...options.kinds)
    }
    if (options.query?.trim()) {
      where.push(`(r.title like ? or r.text like ? or r.meta like ?)`)
      const like = `%${options.query.trim().replace(/[%_]/g, m => `\\${m}`)}%`
      args.push(like, like, like)
    }
    const sql = `from change_records cr join records r on r.id = cr.record where ${where.join(' and ')}`
    const total = (this.db.prepare(`select count(*) as n ${sql.replace(/like \?/g, "like ? escape '\\'")}`).get(...args) as { n: number }).n
    const limit = Math.min(Math.max(options.limit ?? 200, 1), 2000)
    const rows = this.db
      .prepare(`select r.* ${sql.replace(/like \?/g, "like ? escape '\\'")} order by r.at, r.id limit ? offset ?`)
      .all(...args, limit, Math.max(options.offset ?? 0, 0)) as RecordRow[]
    return { total, records: rows.map(toRecord) }
  }

  /** Links touching these records, both directions. */
  linksOf(ids: string[]): EvidenceLink[] {
    if (ids.length === 0) return []
    const unique = [...new Set(ids)].slice(0, 2000)
    const marks = unique.map(() => '?').join(',')
    const rows = this.db.prepare(`select src, dst, why from links where src in (${marks}) or dst in (${marks})`).all(...unique, ...unique) as Array<{ src: string; dst: string; why: string }>
    return rows.map(r => ({ from: r.src, to: r.dst, why: r.why as EvidenceLink['why'] }))
  }

  // --- transcripts -------------------------------------------------------------------------------

  /** Keep a pasted or exported chat, stripped of secrets first. Returns its id for a change's scope. */
  addTranscript(name: string, text: string): { id: string; name: string; redactions: number; chars: number } {
    const body = String(text ?? '')
    if (!body.trim()) throw new InvalidChange('the transcript is empty')
    if (body.length > EVIDENCE_LIMITS.transcriptChars) throw new InvalidChange(`a transcript holds at most ${EVIDENCE_LIMITS.transcriptChars} characters`)
    const { text: safe, hits } = redact(body)
    const id = uid('t')
    const label = clean(name, 120) || 'Pasted transcript'
    this.db.prepare(`insert into transcripts (id, name, text, imported_at, redactions) values (?, ?, ?, ?, ?)`).run(id, label, safe, Date.now(), hits.length)
    this.tick()
    return { id, name: label, redactions: hits.length, chars: safe.length }
  }

  transcripts(ids?: string[]): Array<{ id: string; name: string; text: string; importedAt: number; redactions: number }> {
    const rows = (ids
      ? ids.length
        ? this.db.prepare(`select * from transcripts where id in (${ids.map(() => '?').join(',')})`).all(...ids)
        : []
      : this.db.prepare(`select id, name, '' as text, imported_at, redactions from transcripts order by imported_at desc`).all()) as Array<{ id: string; name: string; text: string; imported_at: number; redactions: number }>
    return rows.map(r => ({ id: r.id, name: r.name, text: r.text, importedAt: r.imported_at, redactions: r.redactions }))
  }
}
