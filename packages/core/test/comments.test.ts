import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { CommentStore, mentionsClaude } from '../src/comments.ts'
import { openDb } from '../src/db.ts'
import { itemsNear } from '../src/geometry.ts'
import { InvalidChange } from '../src/sanitize.ts'
import { NotFound } from '../src/store.ts'
import { freshStore, note } from './helpers.ts'

function setup() {
  const { store } = freshStore()
  const comments = new CommentStore(store.db)
  const board = store.createBoard({ name: 'Plan' }, [{ id: 'i_login', ...note('Login flow') }, { id: 'i_db', ...note('Database') }])
  return { store, comments, board }
}

describe('comment threads', () => {
  test('starts a thread on an item or the board, and moves the clock', () => {
    const { store, comments, board } = setup()
    const before = store.clock()
    const onItem = comments.create(board.id, { item: 'i_login', author: 'you', text: '  Why   a session cookie?  ' })
    assert.equal(onItem.item, 'i_login')
    assert.equal(onItem.resolved, false)
    assert.deepEqual(onItem.comments.map(c => [c.author, c.text]), [['you', 'Why a session cookie?']])
    assert.ok(store.clock() > before)

    const onBoard = comments.create(board.id, { author: 'you', text: 'Overall: is this the right order?' })
    assert.equal(onBoard.item, null)
    assert.throws(() => comments.create(board.id, { item: 'i_nope', author: 'you', text: 'x' }), NotFound)
    assert.throws(() => comments.create('b_nope', { author: 'you', text: 'x' }), NotFound)
    assert.throws(() => comments.create(board.id, { author: 'you', text: '   ' }), InvalidChange)
  })

  test('replies keep their order and can resolve or reopen the thread', () => {
    const { comments, board } = setup()
    const thread = comments.create(board.id, { item: 'i_db', author: 'you', text: 'Which database?' })
    comments.reply(thread.id, { author: 'Claude', text: 'SQLite, through node:sqlite.' })
    const after = comments.reply(thread.id, { author: 'you', text: 'Thanks', resolve: true })
    assert.deepEqual(after.comments.map(c => c.author), ['you', 'claude', 'you'])
    assert.ok(after.comments[1]!.at > after.comments[0]!.at)
    assert.equal(after.resolved, true)
    assert.equal(comments.resolve(thread.id, false).resolved, false)
    assert.equal(comments.resolve(thread.id).resolved, true)
    // A reply's id is not a thread.
    assert.throws(() => comments.reply(after.comments[1]!.id, { author: 'you', text: 'x' }), NotFound)
  })

  test('lists threads by board and item, open or resolved, newest activity first', () => {
    const { store, comments, board } = setup()
    const other = store.createBoard({ name: 'Other' }, [{ id: 'i_x', ...note('x') }])
    const a = comments.create(board.id, { item: 'i_login', author: 'you', text: 'first' })
    const b = comments.create(board.id, { item: 'i_db', author: 'you', text: 'second' })
    const c = comments.create(board.id, { author: 'you', text: 'about the board' })
    comments.create(other.id, { item: 'i_x', author: 'you', text: 'elsewhere' })
    comments.reply(a.id, { author: 'claude', text: 'answer' })
    comments.resolve(b.id)

    assert.deepEqual(comments.threads({ board: board.id }).map(t => t.id)[0], a.id)
    assert.equal(comments.threads({ board: board.id }).length, 3)
    assert.deepEqual(comments.threads({ board: board.id, resolved: false }).map(t => t.id).sort(), [a.id, c.id].sort())
    assert.deepEqual(comments.threads({ board: board.id, resolved: true }).map(t => t.id), [b.id])
    assert.deepEqual(comments.threads({ board: board.id, item: 'i_login' }).map(t => t.comments.length), [2])
    assert.deepEqual(comments.threads({ board: board.id, item: null }).map(t => t.id), [c.id])
    assert.equal(comments.threads().length, 4)
  })

  test('strips secrets before storing', () => {
    const { comments, board } = setup()
    const key = 'sk-ant-api03-' + 'a'.repeat(90)
    const thread = comments.create(board.id, { author: 'you', text: `the key is ${key}` })
    assert.ok(!thread.comments[0]!.text.includes(key))
    assert.ok(thread.comments[0]!.redactions > 0)
    const reply = comments.reply(thread.id, { author: 'claude', text: `use ghp_${'b'.repeat(36)} instead` })
    assert.ok(!reply.comments[1]!.text.includes('b'.repeat(36)))
  })

  test('go with their board; stay, still anchored, when their item is deleted', () => {
    const { store, comments, board } = setup()
    const thread = comments.create(board.id, { item: 'i_login', author: 'you', text: 'keep me' })
    store.apply(board.id, [{ op: 'del', id: 'i_login' }], { actor: 'you' })
    assert.equal(comments.thread(thread.id).item, 'i_login')
    // Undo brings the item back, and the thread is still about it.
    store.undo(board.id)
    assert.ok(store.getBoard(board.id).items.some(i => i.id === 'i_login'))

    store.deleteBoard(board.id)
    assert.throws(() => comments.thread(thread.id), NotFound)
    assert.equal(comments.threads().length, 0)
  })

  test('links an agent reply to the changes it proposed, and the proposal back to the thread', () => {
    const { store, comments, board } = setup()
    const thread = comments.create(board.id, { item: 'i_db', author: 'you', text: '@claude add a note about backups' })
    const proposal = store.propose(board.id, { from: 'comment', summary: 'Backups', items: [{ kind: 'note', text: 'Back up nightly', reason: 'asked in a comment' }] })
    comments.reply(thread.id, { author: 'claude', text: 'Suggested a note.', proposal: proposal.id })
    assert.equal(comments.thread(thread.id).comments[1]!.proposal, proposal.id)
    assert.equal(comments.threadForProposal(proposal.id), thread.id)
    assert.equal(store.proposal(proposal.id).thread, thread.id)
    assert.equal(store.proposal(proposal.id).from, 'comment')
  })

  test('knows an @claude mention from an email address', () => {
    assert.ok(mentionsClaude('@claude why?'))
    assert.ok(mentionsClaude('what do you think, @Claude?'))
    assert.ok(!mentionsClaude('mail claude@example.com'))
    assert.ok(!mentionsClaude('ask @claudette'))
    assert.ok(!mentionsClaude('no mention here'))
  })

  test('pins a thread to a spot, moves it, and keeps it apart from item and board threads', () => {
    const { store, comments, board } = setup()
    const before = store.clock()
    const pin = comments.create(board.id, { at: { x: 120.6, y: -40.2 }, author: 'you', text: 'Why is this empty?' })
    assert.deepEqual(pin.pin, { x: 121, y: -40 })
    assert.equal(pin.item, null)
    assert.ok(store.clock() > before)
    // Item and board threads have no spot.
    assert.equal(comments.create(board.id, { item: 'i_db', author: 'you', text: 'x' }).pin, undefined)
    const onBoard = comments.create(board.id, { author: 'you', text: 'y' })
    assert.equal(onBoard.pin, undefined)

    // Replies keep the pin where it is; it is listed with board-level threads (no item).
    comments.reply(pin.id, { author: 'claude', text: 'Nothing is there yet.' })
    assert.deepEqual(comments.thread(pin.id).pin, { x: 121, y: -40 })
    assert.deepEqual(comments.threads({ board: board.id, item: null }).map(t => t.id).sort(), [pin.id, onBoard.id].sort())

    const ticked = store.clock()
    assert.deepEqual(comments.move(pin.id, { x: 300, y: 400 }).pin, { x: 300, y: 400 })
    assert.ok(store.clock() > ticked)
    assert.deepEqual(comments.threads({ board: board.id }).find(t => t.id === pin.id)?.pin, { x: 300, y: 400 })
    assert.equal(comments.resolve(pin.id).pin?.x, 300)

    assert.throws(() => comments.move(onBoard.id, { x: 1, y: 1 }), InvalidChange)
    assert.throws(() => comments.move('c_nope', { x: 1, y: 1 }), NotFound)
    assert.throws(() => comments.move(pin.id, { x: Number.NaN, y: 1 }), InvalidChange)
    assert.throws(() => comments.create(board.id, { at: { x: 1e9, y: 0 }, author: 'you', text: 'far' }), InvalidChange)
    assert.throws(() => comments.create(board.id, { item: 'i_db', at: { x: 0, y: 0 }, author: 'you', text: 'both' }), InvalidChange)
  })

  test('adds the pin columns to a database made before pins, keeping its threads', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'cdb-old-')), 'boards.db')
    // The comments table as it was first made, with a board and a thread in it.
    const old = new DatabaseSync(path)
    old.exec(`
      create table boards (id text primary key, name text not null, layout text not null, created_at integer not null, updated_at integer not null, rev integer not null default 0);
      create table comments (id text primary key, board text not null references boards(id) on delete cascade, thread text not null, item text, author text not null, text text not null, at integer not null, resolved integer not null default 0, proposal text, redactions integer not null default 0);
      insert into boards values ('b_old', 'Old', 'free', 1, 1, 0);
      insert into comments (id, board, thread, item, author, text, at) values ('c_old', 'b_old', 'c_old', null, 'you', 'from before pins', 5);
    `)
    old.close()

    const db = openDb(path)
    const columns = (db.prepare('pragma table_info(comments)').all() as Array<{ name: string }>).map(c => c.name)
    assert.ok(columns.includes('x') && columns.includes('y'))
    const comments = new CommentStore(db)
    const kept = comments.thread('c_old')
    assert.equal(kept.comments[0]!.text, 'from before pins')
    assert.equal(kept.pin, undefined)
    assert.deepEqual(comments.create('b_old', { at: { x: 5, y: 6 }, author: 'you', text: 'pinned' }).pin, { x: 5, y: 6 })
    db.close()
    // Opening again finds the columns there and leaves them be.
    openDb(path).close()
  })

  test('finds the items near a spot, nearest first, never arrows or ink', () => {
    const items = [
      { id: 'far', ...note('far away', 2000, 2000) },
      { id: 'under', ...note('under the pin', 0, 0) },
      { id: 'beside', ...note('beside it', 300, 0) },
      { id: 'group', kind: 'group', title: 'Around', x: -50, y: -50, w: 600, h: 300 },
      { id: 'arrow', kind: 'arrow', from: 'under', to: 'beside' },
      { id: 'ink', kind: 'stroke', x: 50, y: 50, points: [0, 0, 10, 10], color: 'ink', width: 3 }
    ] as unknown as Parameters<typeof itemsNear>[0]
    assert.deepEqual(itemsNear(items, { x: 100, y: 60 }).map(i => i.id), ['under', 'group', 'beside'])
    assert.deepEqual(itemsNear(items, { x: 100, y: 60 }, 0).map(i => i.id), ['under', 'group'])
  })
})
