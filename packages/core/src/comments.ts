import type { DatabaseSync } from 'node:sqlite'
import { redact } from './evidence/redact.ts'
import { uid } from './ids.ts'
import { clean, InvalidChange } from './sanitize.ts'
import { NotFound } from './store.ts'

export type Comment = {
  id: string
  thread: string
  author: string
  text: string
  at: number
  /** Changes this comment suggested; they wait in Suggestions. */
  proposal?: string
  redactions: number
}

export type Thread = {
  id: string
  board: string
  /** The board item it is about; null for the whole board. */
  item: string | null
  resolved: boolean
  at: number
  updatedAt: number
  comments: Comment[]
}

type Row = { id: string; board: string; thread: string; item: string | null; author: string; text: string; at: number; resolved: number; proposal: string | null; redactions: number }

export const COMMENT_LIMIT = 2000

/** A mention that asks an agent to answer: `@claude`, not an email address or `@claudette`. */
export const MENTION = /(^|[^\w@.])@claude\b/i
export const mentionsClaude = (text: string) => MENTION.test(text)

/** Who wrote a comment: `you` for the person, otherwise an agent's name. */
const authorOf = (value: unknown) => clean(value, 40).toLowerCase() || 'claude'

/**
 * Comment threads on a board, anchored to an item or to the board itself. Text is cleaned and
 * stripped of secrets before it is stored, like every other text the board keeps; every write
 * moves the shared clock so open pages refresh.
 */
export class CommentStore {
  readonly db: DatabaseSync

  constructor(db: DatabaseSync) {
    this.db = db
  }

  private tick(): void {
    this.db.prepare(`update meta set value = cast(value as integer) + 1 where key = 'clock'`).run()
  }

  private textOf(value: unknown): { text: string; redactions: number } {
    const tidy = clean(value, COMMENT_LIMIT, true)
    if (!tidy) throw new InvalidChange('write something first')
    const { text, hits } = redact(tidy)
    return { text, redactions: hits.length }
  }

  /** Start a thread on an item (or the board when `item` is empty). */
  create(boardId: string, input: { item?: string | null; author: string; text: string }): Thread {
    const board = this.db.prepare(`select id from boards where id = ?`).get(boardId)
    if (!board) throw new NotFound(`no board ${boardId}`)
    const item = input.item || null
    if (item && !this.db.prepare(`select 1 from items where board = ? and id = ?`).get(boardId, item)) throw new NotFound(`no item ${item} on this board`)
    const { text, redactions } = this.textOf(input.text)
    const id = uid('c')
    this.db
      .prepare(`insert into comments (id, board, thread, item, author, text, at, resolved, redactions) values (?, ?, ?, ?, ?, ?, ?, 0, ?)`)
      .run(id, boardId, id, item, authorOf(input.author), text, Date.now(), redactions)
    this.tick()
    return this.thread(id)
  }

  /** Add to a thread. `resolve` true or false also closes or reopens it in the same step. */
  reply(threadId: string, input: { author: string; text: string; proposal?: string; resolve?: boolean }): Thread {
    const root = this.root(threadId)
    const { text, redactions } = this.textOf(input.text)
    const at = Math.max(Date.now(), this.latest(threadId) + 1)
    this.db
      .prepare(`insert into comments (id, board, thread, item, author, text, at, resolved, proposal, redactions) values (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`)
      .run(uid('c'), root.board, threadId, root.item, authorOf(input.author), text, at, input.proposal ?? null, redactions)
    if (input.resolve !== undefined) this.db.prepare(`update comments set resolved = ? where id = ?`).run(input.resolve ? 1 : 0, threadId)
    this.tick()
    return this.thread(threadId)
  }

  resolve(threadId: string, resolved = true): Thread {
    this.root(threadId)
    this.db.prepare(`update comments set resolved = ? where id = ?`).run(resolved ? 1 : 0, threadId)
    this.tick()
    return this.thread(threadId)
  }

  thread(threadId: string): Thread {
    const rows = this.db.prepare(`select * from comments where thread = ? order by at, rowid`).all(threadId) as Row[]
    if (rows.length === 0) throw new NotFound(`no comment thread ${threadId}`)
    return toThread(rows)
  }

  /** Threads newest activity first: on one board (or every board), optionally one item, open ones unless asked. */
  threads(filter: { board?: string; item?: string | null; resolved?: boolean } = {}): Thread[] {
    const where: string[] = []
    const args: Array<string | number> = []
    const add = (clause: string, ...values: Array<string | number>) => {
      where.push(clause)
      args.push(...values)
    }
    // Replies carry their thread's board and item, so both filter every row of a thread alike.
    if (filter.board) add('board = ?', filter.board)
    if (filter.item === null) add('item is null')
    else if (filter.item) add('item = ?', filter.item)
    if (filter.resolved !== undefined) add('thread in (select id from comments where id = thread and resolved = ?)', filter.resolved ? 1 : 0)
    const rows = this.db.prepare(`select * from comments ${where.length ? `where ${where.join(' and ')}` : ''} order by at, rowid`).all(...args) as Row[]
    const byThread = new Map<string, Row[]>()
    for (const row of rows) byThread.set(row.thread, [...(byThread.get(row.thread) ?? []), row])
    return [...byThread.values()].map(toThread).sort((a, b) => b.updatedAt - a.updatedAt)
  }

  /** The thread an agent's reply proposed these changes in, if any. */
  threadForProposal(proposalId: string): string | undefined {
    return (this.db.prepare(`select thread from comments where proposal = ? limit 1`).get(proposalId) as { thread: string } | undefined)?.thread
  }

  private root(threadId: string): Row {
    const row = this.db.prepare(`select * from comments where id = ? and thread = id`).get(threadId) as Row | undefined
    if (!row) throw new NotFound(`no comment thread ${threadId}`)
    return row
  }

  private latest(threadId: string): number {
    return (this.db.prepare(`select max(at) as at from comments where thread = ?`).get(threadId) as { at: number }).at
  }
}

function toThread(rows: Row[]): Thread {
  const root = rows.find(r => r.id === r.thread) ?? rows[0]!
  return {
    id: root.thread,
    board: root.board,
    item: root.item,
    resolved: root.resolved === 1,
    at: root.at,
    updatedAt: Math.max(...rows.map(r => r.at)),
    comments: rows.map(r => ({ id: r.id, thread: r.thread, author: r.author, text: r.text, at: r.at, redactions: r.redactions, ...(r.proposal ? { proposal: r.proposal } : {}) }))
  }
}
