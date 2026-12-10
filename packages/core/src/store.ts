import type { DatabaseSync } from 'node:sqlite'
import { openDb } from './db.ts'
import { boundsOf, boxOf, freeSpot, GAP, overlaps } from './geometry.ts'
import { ID_PATTERN, uid } from './ids.ts'
import { clean, compact, InvalidChange, NOTE_SIZE, CARD_SIZE, sanitizeItem } from './sanitize.ts'
import {
  LIMITS,
  type Actor,
  type BatchResult,
  type Board,
  type BoardMeta,
  type Change,
  type Item,
  type ItemData,
  type Layout,
  type Proposal,
  type ProposalItem,
  type ProposalItemPayload
} from './types.ts'

type Entry = { id: string; before: Item | null; after: Item | null }
type BoardRow = { id: string; name: string; layout: string; created_at: number; updated_at: number; rev: number }

export class NotFound extends Error {}

/** Room above a group's members for its title. */
const HEAD = 56

const stable = (value: unknown): string =>
  value === null || typeof value !== 'object'
    ? JSON.stringify(value)
    : Array.isArray(value)
      ? `[${value.map(stable).join(',')}]`
      : `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`).join(',')}}`
const same = (a: Item | null, b: Item | null) => stable(a) === stable(b)

export type BoardSummary = BoardMeta & { counts: Record<string, number>; pending: number }
export type History = { canUndo: boolean; canRedo: boolean }

/**
 * Boards, their items, the history of every change, and proposals waiting for review.
 *
 * Every mutation goes through `apply`, which records one batch of before/after snapshots. Undo,
 * redo and taking back an accepted proposal all replay those snapshots, so nothing changes a board
 * without leaving a way back.
 */
export class BoardStore {
  readonly db: DatabaseSync

  constructor(db: DatabaseSync = openDb()) {
    this.db = db
  }

  /** Goes up on every write by any process sharing the database, so readers know to refetch. */
  clock(): number {
    const row = this.db.prepare(`select value from meta where key = 'clock'`).get() as { value: string }
    return Number(row.value)
  }

  private tick(): void {
    this.db.prepare(`update meta set value = cast(value as integer) + 1 where key = 'clock'`).run()
  }

  private depth = 0

  /** One transaction; a nested call joins the outer one, so compound operations stay atomic. */
  private tx<T>(work: () => T): T {
    if (this.depth > 0) return work()
    this.db.exec('begin immediate')
    this.depth += 1
    try {
      const out = work()
      this.db.exec('commit')
      return out
    } catch (error) {
      this.db.exec('rollback')
      throw error
    } finally {
      this.depth -= 1
    }
  }

  // --- boards ------------------------------------------------------------------------------------

  listBoards(): BoardSummary[] {
    const rows = this.db.prepare(`select * from boards order by updated_at desc`).all() as BoardRow[]
    const counts = this.db.prepare(`select board, kind, count(*) as n from items group by board, kind`).all() as Array<{ board: string; kind: string; n: number }>
    const pending = this.db
      .prepare(`select p.board as board, count(*) as n from proposal_items i join proposals p on p.id = i.proposal where i.state = 'pending' group by p.board`)
      .all() as Array<{ board: string; n: number }>
    return rows.map(row => ({
      ...this.meta(row),
      counts: Object.fromEntries(counts.filter(c => c.board === row.id).map(c => [c.kind, c.n])),
      pending: pending.find(p => p.board === row.id)?.n ?? 0
    }))
  }

  private meta(row: BoardRow): BoardMeta {
    return { id: row.id, name: row.name, layout: row.layout as Layout | 'free', createdAt: row.created_at, updatedAt: row.updated_at, rev: row.rev }
  }

  private row(id: string): BoardRow {
    const row = this.db.prepare(`select * from boards where id = ?`).get(id) as BoardRow | undefined
    if (!row) throw new NotFound(`no board ${id}`)
    return row
  }

  getBoard(id: string): Board {
    const row = this.row(id)
    return { ...this.meta(row), items: this.items(id) }
  }

  /** A board by id, else by name: exact (any case) before a unique prefix. */
  findBoard(ref: string): Board | null {
    const wanted = ref.trim()
    if (!wanted) return null
    const byId = this.db.prepare(`select id from boards where id = ?`).get(wanted) as { id: string } | undefined
    if (byId) return this.getBoard(byId.id)
    const all = this.db.prepare(`select id, name from boards`).all() as Array<{ id: string; name: string }>
    const low = wanted.toLowerCase()
    const exact = all.find(b => b.name.toLowerCase() === low)
    if (exact) return this.getBoard(exact.id)
    const starts = all.filter(b => b.name.toLowerCase().startsWith(low))
    return starts.length === 1 ? this.getBoard(starts[0]!.id) : null
  }

  history(id: string): History {
    const undo = this.db.prepare(`select 1 from batches where board = ? and undoable = 1 and state = 'applied' limit 1`).get(id)
    const redo = this.db.prepare(`select 1 from batches where board = ? and state = 'undone' limit 1`).get(id)
    return { canUndo: Boolean(undo), canRedo: Boolean(redo) }
  }

  private items(board: string): Item[] {
    const rows = this.db.prepare(`select id, data, z, rev from items where board = ? order by z, id`).all(board) as Array<{ id: string; data: string; z: number; rev: number }>
    return rows.map(row => ({ ...(JSON.parse(row.data) as ItemData), id: row.id, z: row.z, rev: row.rev }))
  }

  createBoard(input: { name: string; layout?: Layout | 'free' }, items: Array<ItemData & { id?: string }> = [], actor: Actor = 'you'): Board {
    const id = uid('b')
    const now = Date.now()
    const name = clean(input.name, LIMITS.name) || 'Untitled board'
    this.tx(() => {
      this.db.prepare(`insert into boards (id, name, layout, created_at, updated_at, rev) values (?, ?, ?, ?, ?, 0)`).run(id, name, input.layout ?? 'free', now, now)
      this.tick()
    })
    if (items.length > 0) {
      // The first layout is not an undo step: undoing it would leave an empty board, which is what delete is for.
      this.apply(id, items.map(item => ({ op: 'put', item })), { actor, undoable: false, label: 'Laid out the board' })
    }
    return this.getBoard(id)
  }

  renameBoard(id: string, name: string): Board {
    this.tx(() => {
      const row = this.row(id)
      this.db.prepare(`update boards set name = ?, updated_at = ?, rev = ? where id = ?`).run(clean(name, LIMITS.name) || row.name, Date.now(), row.rev + 1, id)
      this.tick()
    })
    return this.getBoard(id)
  }

  deleteBoard(id: string): void {
    this.tx(() => {
      this.row(id)
      this.db.prepare(`delete from boards where id = ?`).run(id)
      // A change explained on this board has no board any more (its evidence stays).
      this.db.prepare(`update changes set board = null where board = ?`).run(id)
      this.tick()
    })
  }

  // --- the one mutation door ---------------------------------------------------------------------

  apply(boardId: string, changes: Change[], options: { actor: Actor; undoable?: boolean; label?: string }): BatchResult {
    const undoable = options.undoable ?? true
    return this.tx(() => {
      const row = this.row(boardId)
      const rev = row.rev + 1
      const current = new Map(this.items(boardId).map(item => [item.id, item]))
      const touched = new Map<string, Item | null>()
      const ids: string[] = []
      const remember = (id: string) => {
        if (!touched.has(id)) touched.set(id, current.get(id) ?? null)
      }
      let topZ = Math.max(0, ...[...current.values()].map(item => item.z))
      let bottomZ = Math.min(0, ...[...current.values()].map(item => item.z))

      const remove = (id: string) => {
        if (!current.has(id)) return
        remember(id)
        current.delete(id)
        for (const other of [...current.values()]) {
          if (other.kind === 'arrow' && (other.from === id || other.to === id)) {
            remember(other.id)
            current.delete(other.id)
          } else if ('group' in other && other.group === id) {
            remember(other.id)
            const { group: _drop, ...rest } = other
            current.set(other.id, { ...rest, rev } as Item)
          }
        }
      }

      for (const change of changes) {
        if (change.op === 'put') {
          const id = change.item.id ?? uid('i')
          if (!ID_PATTERN.test(id)) throw new InvalidChange(`bad item id ${JSON.stringify(id)}`)
          const data = compact(sanitizeItem(change.item as unknown as Record<string, unknown>))
          const existing = current.get(id)
          const z =
            typeof change.item.z === 'number' ? change.item.z : existing ? existing.z : data.kind === 'group' ? --bottomZ : ++topZ
          remember(id)
          current.set(id, { ...data, id, z, rev } as Item)
          ids.push(id)
        } else if (change.op === 'patch') {
          const existing = current.get(change.id)
          if (!existing) throw new InvalidChange(`no item ${change.id}`)
          const { id: _i, rev: _r, kind: _k, z, ...fields } = change.fields
          const merged = compact(sanitizeItem({ ...existing, ...fields, kind: existing.kind }))
          remember(change.id)
          current.set(change.id, { ...merged, id: change.id, z: typeof z === 'number' ? z : existing.z, rev } as Item)
          ids.push(change.id)
        } else if (change.op === 'del') {
          remove(change.id)
        } else {
          throw new InvalidChange('unknown change')
        }
      }

      for (const item of current.values()) {
        if (item.kind === 'arrow') {
          const from = current.get(item.from)
          const to = current.get(item.to)
          if (!from || !to || from.kind === 'arrow' || to.kind === 'arrow') throw new InvalidChange(`arrow ${item.id} must join two items on the board`)
        }
        if ('group' in item && item.group && current.get(item.group)?.kind !== 'group') {
          throw new InvalidChange(`item ${item.id} names a group that is not on the board`)
        }
      }
      if (current.size > LIMITS.items) throw new InvalidChange(`a board holds at most ${LIMITS.items} items`)

      const entries: Entry[] = []
      for (const [id, before] of touched) {
        const after = current.get(id) ?? null
        if (!same(before, after)) entries.push({ id, before, after })
      }
      if (entries.length === 0) return { batch: 0, board: { ...this.meta(row), items: [...current.values()] }, ids }

      this.write(boardId, entries.map(e => e.after ?? e.id))
      if (undoable) this.db.prepare(`update batches set state = 'dropped' where board = ? and state = 'undone'`).run(boardId)
      const batch = this.db
        .prepare(`insert into batches (board, actor, at, undoable, state, label, entries) values (?, ?, ?, ?, 'applied', ?, ?)`)
        .run(boardId, options.actor, Date.now(), undoable ? 1 : 0, options.label ?? null, JSON.stringify(entries))
      this.bump(boardId, rev)
      return { batch: Number(batch.lastInsertRowid), board: this.getBoard(boardId), ids }
    })
  }

  /** Write final item states. A string means the item is gone. */
  private write(boardId: string, finals: Array<Item | string>): void {
    const upsert = this.db.prepare(
      `insert into items (board, id, kind, data, z, rev) values (?, ?, ?, ?, ?, ?)
       on conflict (board, id) do update set kind = excluded.kind, data = excluded.data, z = excluded.z, rev = excluded.rev`
    )
    const del = this.db.prepare(`delete from items where board = ? and id = ?`)
    for (const final of finals) {
      if (typeof final === 'string') {
        del.run(boardId, final)
      } else {
        const { id, z, rev, ...data } = final
        upsert.run(boardId, id, data.kind, JSON.stringify(data), z, rev)
      }
    }
  }

  private bump(boardId: string, rev: number): void {
    this.db.prepare(`update boards set rev = ?, updated_at = ? where id = ?`).run(rev, Date.now(), boardId)
    this.tick()
  }

  /**
   * Put each entry back to `target` (before for undo, after for redo). An entry whose item changed
   * since is left alone and counted, so a later edit is never silently thrown away.
   */
  private replay(boardId: string, entries: Entry[], direction: 'back' | 'forward'): number {
    const row = this.row(boardId)
    const rev = row.rev + 1
    const current = new Map(this.items(boardId).map(item => [item.id, item]))
    let skipped = 0
    const finals: Array<Item | string> = []
    for (const entry of direction === 'back' ? [...entries].reverse() : entries) {
      const expected = direction === 'back' ? entry.after : entry.before
      const target = direction === 'back' ? entry.before : entry.after
      const now = current.get(entry.id) ?? null
      // Compare content, not revision numbers: undo itself stamps a new revision on what it restores.
      const unchanged = expected === null ? now === null : now !== null && same({ ...now, rev: 0 }, { ...expected, rev: 0 })
      if (!unchanged) {
        skipped += 1
        continue
      }
      if (target) {
        const restored = { ...target, rev }
        current.set(entry.id, restored)
        finals.push(restored)
      } else {
        current.delete(entry.id)
        finals.push(entry.id)
      }
    }
    // An arrow can only come back if both its ends did.
    for (const item of current.values()) {
      if (item.kind === 'arrow' && (!current.has(item.from) || !current.has(item.to))) {
        current.delete(item.id)
        finals.push(item.id)
      }
    }
    this.write(boardId, finals)
    this.bump(boardId, rev)
    return skipped
  }

  undo(boardId: string): { board: Board; done: boolean; skipped: number } {
    return this.tx(() => {
      const batch = this.db
        .prepare(`select id, entries from batches where board = ? and undoable = 1 and state = 'applied' order by id desc limit 1`)
        .get(boardId) as { id: number; entries: string } | undefined
      if (!batch) return { board: this.getBoard(boardId), done: false, skipped: 0 }
      const skipped = this.replay(boardId, JSON.parse(batch.entries), 'back')
      this.db.prepare(`update batches set state = 'undone' where id = ?`).run(batch.id)
      return { board: this.getBoard(boardId), done: true, skipped }
    })
  }

  redo(boardId: string): { board: Board; done: boolean; skipped: number } {
    return this.tx(() => {
      const batch = this.db
        .prepare(`select id, entries from batches where board = ? and state = 'undone' order by id asc limit 1`)
        .get(boardId) as { id: number; entries: string } | undefined
      if (!batch) return { board: this.getBoard(boardId), done: false, skipped: 0 }
      const skipped = this.replay(boardId, JSON.parse(batch.entries), 'forward')
      this.db.prepare(`update batches set state = 'applied' where id = ?`).run(batch.id)
      return { board: this.getBoard(boardId), done: true, skipped }
    })
  }

  // --- proposals ---------------------------------------------------------------------------------

  /**
   * Record changes someone proposes. Nothing touches the board until each item is accepted.
   * Checks against the live board give the proposer specific feedback; acceptance checks again.
   */
  propose(boardId: string, input: { from: string; summary: string; items: Array<ProposalItemPayload & { reason: string }> }): Proposal {
    const board = this.getBoard(boardId)
    const byId = new Map(board.items.map(item => [item.id, item]))
    if (input.items.length === 0) throw new InvalidChange('propose at least one change')
    if (input.items.length > LIMITS.proposalItems) throw new InvalidChange(`at most ${LIMITS.proposalItems} changes per proposal`)
    const items = input.items.map((raw, index) => {
      const reason = clean(raw.reason, LIMITS.reason)
      if (!reason) throw new InvalidChange(`change ${index + 1}: give a short reason the person can read`)
      return { payload: this.checkPayload(raw, byId, index), reason }
    })
    const id = uid('p')
    const at = Date.now()
    this.tx(() => {
      this.db.prepare(`insert into proposals (id, board, src, summary, at) values (?, ?, ?, ?, ?)`).run(id, boardId, clean(input.from, 40) || 'claude', clean(input.summary, LIMITS.reason) || 'Suggested changes', at)
      const insert = this.db.prepare(`insert into proposal_items (id, proposal, seq, payload, reason, state) values (?, ?, ?, ?, ?, 'pending')`)
      items.forEach((item, seq) => insert.run(uid('pi'), id, seq, JSON.stringify(item.payload), item.reason))
      this.tick()
    })
    return this.proposal(id)
  }

  private checkPayload(raw: ProposalItemPayload, byId: Map<string, Item>, index: number): ProposalItemPayload {
    const where = `change ${index + 1}`
    const groupOk = (group?: string) => {
      if (group && byId.get(group)?.kind !== 'group') throw new InvalidChange(`${where}: ${group} is not a group on this board`)
      return group || undefined
    }
    switch (raw.kind) {
      case 'note': {
        const text = clean(raw.text, LIMITS.text)
        if (!text) throw new InvalidChange(`${where}: a note needs text`)
        return compact({ kind: 'note', text, color: raw.color, group: groupOk(raw.group) })
      }
      case 'action': {
        const text = clean(raw.text, LIMITS.text)
        if (!text) throw new InvalidChange(`${where}: an action item needs text`)
        return compact({ kind: 'action', text, owner: clean(raw.owner, 40) || undefined, due: clean(raw.due, 40) || undefined, group: groupOk(raw.group) })
      }
      case 'group': {
        const title = clean(raw.title, LIMITS.title)
        const notes = [...new Set((raw.notes ?? []).map(String))]
        if (!title) throw new InvalidChange(`${where}: a group needs a title`)
        if (notes.length < 2) throw new InvalidChange(`${where}: a group gathers at least two items`)
        const missing = notes.filter(id => !byId.has(id) || ['arrow', 'group', 'stroke'].includes(byId.get(id)!.kind))
        if (missing.length) throw new InvalidChange(`${where}: not notes on this board: ${missing.join(', ')}`)
        return { kind: 'group', title, notes }
      }
      case 'result': {
        if (!byId.has(raw.note)) throw new InvalidChange(`${where}: no item ${raw.note} on this board`)
        const body = clean(raw.body, LIMITS.cardBody, true)
        if (!body) throw new InvalidChange(`${where}: a result needs a body`)
        return { kind: 'result', note: raw.note, title: clean(raw.title, LIMITS.title) || 'Result', body }
      }
      default:
        throw new InvalidChange(`${where}: unknown kind`)
    }
  }

  proposal(id: string): Proposal {
    const row = this.db.prepare(`select * from proposals where id = ?`).get(id) as { id: string; board: string; src: string; summary: string; at: number } | undefined
    if (!row) throw new NotFound(`no proposal ${id}`)
    const items = this.db.prepare(`select * from proposal_items where proposal = ? order by seq`).all(id) as Array<{ id: string; payload: string; reason: string; state: string; receipt: number | null }>
    const thread = this.db.prepare(`select thread from comments where proposal = ? limit 1`).get(id) as { thread: string } | undefined
    return {
      id: row.id,
      board: row.board,
      from: row.src,
      summary: row.summary,
      at: row.at,
      items: items.map(item => compact({
        id: item.id,
        proposal: row.id,
        payload: JSON.parse(item.payload),
        reason: item.reason,
        state: item.state,
        receipt: item.receipt ?? undefined
      }) as ProposalItem),
      ...(thread ? { thread: thread.thread } : {})
    }
  }

  /** Proposals on a board that still have something to decide or take back, newest first. */
  proposals(boardId: string): Proposal[] {
    const rows = this.db
      .prepare(`select distinct p.id from proposals p join proposal_items i on i.proposal = p.id where p.board = ? and i.state in ('pending', 'accepted') order by p.at desc`)
      .all(boardId) as Array<{ id: string }>
    return rows.map(row => this.proposal(row.id))
  }

  private proposalItem(itemId: string): { item: ProposalItem; boardId: string } {
    const row = this.db
      .prepare(`select i.*, p.board as board from proposal_items i join proposals p on p.id = i.proposal where i.id = ?`)
      .get(itemId) as { id: string; proposal: string; payload: string; reason: string; state: string; receipt: number | null; board: string } | undefined
    if (!row) throw new NotFound(`no proposed change ${itemId}`)
    return {
      boardId: row.board,
      item: { id: row.id, proposal: row.proposal, payload: JSON.parse(row.payload), reason: row.reason, state: row.state as ProposalItem['state'], receipt: row.receipt ?? undefined }
    }
  }

  accept(itemId: string): BatchResult {
    return this.tx(() => {
      const { item, boardId } = this.proposalItem(itemId)
      if (item.state !== 'pending') throw new InvalidChange('this change was already decided')
      const board = this.getBoard(boardId)
      const byId = new Map(board.items.map(i => [i.id, i]))
      // The board may have moved on since the proposal: check again against what is there now.
      const payload = this.checkPayload(item.payload, byId, 0)
      const result = this.apply(boardId, this.placeProposal(board, payload), { actor: 'claude', label: `Accepted: ${item.reason}` })
      this.db.prepare(`update proposal_items set state = 'accepted', receipt = ? where id = ?`).run(result.batch, itemId)
      this.tick()
      return result
    })
  }

  skip(itemId: string): void {
    const { item } = this.proposalItem(itemId)
    if (item.state !== 'pending') throw new InvalidChange('this change was already decided')
    this.db.prepare(`update proposal_items set state = 'skipped' where id = ?`).run(itemId)
    this.tick()
  }

  /** Undo one accepted change, even if other edits came after it, unless those edits touched it. */
  takeBack(itemId: string): { board: Board; skipped: number } {
    const { item, boardId } = this.proposalItem(itemId)
    if (item.state !== 'accepted' || !item.receipt) throw new InvalidChange('only an accepted change can be taken back')
    return this.tx(() => {
      const batch = this.db.prepare(`select state, entries from batches where id = ?`).get(item.receipt!) as { state: string; entries: string } | undefined
      let skipped = 0
      if (batch?.state === 'applied') {
        skipped = this.replay(boardId, JSON.parse(batch.entries), 'back')
        if (skipped > 0) throw new InvalidChange('something changed these since they were accepted; use undo or edit them by hand')
        this.db.prepare(`update batches set state = 'reverted' where id = ?`).run(item.receipt!)
      }
      this.db.prepare(`update proposal_items set state = 'taken_back' where id = ?`).run(itemId)
      this.tick()
      return { board: this.getBoard(boardId), skipped }
    })
  }

  /** Where an accepted change lands: in its group, beside its note, or in open space below the board. */
  private placeProposal(board: Board, payload: ProposalItemPayload): Change[] {
    const items = board.items
    const byId = new Map(items.map(i => [i.id, i]))
    const bounds = boundsOf(items)
    const below = { x: bounds?.x ?? 0, y: bounds ? bounds.y + bounds.h + GAP * 2 : 0 }

    const intoGroup = (groupId: string | undefined, w: number, h: number): { at: { x: number; y: number }; grow: Change[] } => {
      const group = groupId ? byId.get(groupId) : undefined
      if (!group || group.kind !== 'group') return { at: freeSpot(items, w, h, below), grow: [] }
      const members = items.filter(i => 'group' in i && i.group === group.id)
      const inner = boundsOf(members)
      const at = freeSpot(items, w, h, { x: group.x + GAP, y: (inner ? inner.y + inner.h : group.y + 40) + GAP }, new Set([group.id]))
      const needH = at.y + h + GAP - group.y
      const needW = at.x + w + GAP - group.x
      const grow: Change[] = needH > group.h || needW > group.w ? [{ op: 'patch', id: group.id, fields: { h: Math.max(group.h, needH), w: Math.max(group.w, needW) } }] : []
      return { at, grow }
    }

    switch (payload.kind) {
      case 'note':
      case 'action': {
        const { at, grow } = intoGroup(payload.group, NOTE_SIZE.w, NOTE_SIZE.h)
        const item =
          payload.kind === 'note'
            ? { kind: 'note' as const, text: payload.text, color: payload.color ?? 'yellow', group: payload.group, ...at, ...NOTE_SIZE }
            : { kind: 'action' as const, text: payload.text, owner: payload.owner, due: payload.due, group: payload.group, ...at, ...NOTE_SIZE }
        return [...grow, { op: 'put', item }]
      }
      case 'group': {
        const members = payload.notes.map(id => byId.get(id)!).filter(Boolean)
        const memberIds = new Set(members.map(m => m.id))
        const id = uid('i')
        const frame = (box: { x: number; y: number; w: number; h: number }) => ({ id, kind: 'group' as const, title: payload.title, x: box.x - GAP, y: box.y - HEAD, w: box.w + GAP * 2, h: box.h + HEAD + GAP })
        // Members already together, with nothing else inside their frame: frame them where they are.
        const inner = boundsOf(members)!
        const together = frame(inner)
        const intruders = items.filter(i => !memberIds.has(i.id) && i.kind !== 'arrow' && overlaps(boxOf(i)!, together))
        if (intruders.length === 0) {
          return [{ op: 'put', item: together }, ...members.map(m => ({ op: 'patch' as const, id: m.id, fields: { group: id } }))]
        }
        // Otherwise gather them in a compact grid in open space near the first one.
        const boxes = members.map(m => boxOf(m)!)
        const cols = Math.min(3, Math.ceil(Math.sqrt(members.length)))
        const cellW = Math.max(...boxes.map(b => b.w))
        const cellH = Math.max(...boxes.map(b => b.h))
        const rows = Math.ceil(members.length / cols)
        const gridW = cols * cellW + (cols - 1) * GAP
        const gridH = rows * cellH + (rows - 1) * GAP
        const outer = { w: gridW + GAP * 2, h: gridH + HEAD + GAP }
        const spot = freeSpot(items, outer.w, outer.h, { x: boxes[0]!.x, y: boxes[0]!.y }, memberIds, { avoidGroups: true })
        const origin = { x: spot.x + GAP, y: spot.y + HEAD }
        return [
          { op: 'put', item: frame({ ...origin, w: gridW, h: gridH }) },
          ...members.map((m, i) => ({
            op: 'patch' as const,
            id: m.id,
            fields: { group: id, x: origin.x + (i % cols) * (cellW + GAP), y: origin.y + Math.floor(i / cols) * (cellH + GAP) }
          }))
        ]
      }
      case 'result': {
        const note = byId.get(payload.note)!
        const box = boxOf(note) ?? { x: 0, y: 0, w: 0, h: 0 }
        const at = freeSpot(items, CARD_SIZE.w, CARD_SIZE.h, { x: box.x + box.w + GAP, y: box.y })
        const group = 'group' in note ? note.group : undefined
        return [
          { op: 'put', item: { kind: 'card', title: payload.title, body: payload.body, for: note.id, by: 'claude', group, ...at, ...CARD_SIZE } }
        ]
      }
    }
  }
}
