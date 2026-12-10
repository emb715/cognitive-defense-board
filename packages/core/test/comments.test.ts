import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { CommentStore, mentionsClaude } from '../src/comments.ts'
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
})
