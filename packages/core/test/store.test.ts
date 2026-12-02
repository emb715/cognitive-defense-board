import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { openDb } from '../src/db.ts'
import { InvalidChange } from '../src/sanitize.ts'
import { BoardStore } from '../src/store.ts'
import { freshStore, note } from './helpers.ts'

describe('board store: the mutation door', () => {
  test('puts, patches and deletes items as one batch each', () => {
    const { store } = freshStore()
    const board = store.createBoard({ name: 'Plan' })
    const { ids, board: after } = store.apply(board.id, [{ op: 'put', item: note('first') }], { actor: 'you' })
    assert.equal(after.items.length, 1)
    assert.equal(after.items[0]!.id, ids[0])

    store.apply(board.id, [{ op: 'patch', id: ids[0]!, fields: { text: 'changed', color: 'blue' } }], { actor: 'you' })
    const patched = store.getBoard(board.id).items[0]!
    assert.equal(patched.kind === 'note' && patched.text, 'changed')
    assert.equal(patched.kind === 'note' && patched.color, 'blue')

    store.apply(board.id, [{ op: 'del', id: ids[0]! }], { actor: 'you' })
    assert.equal(store.getBoard(board.id).items.length, 0)
  })

  test('never trusts the shape it is sent', () => {
    const { store } = freshStore()
    const board = store.createBoard({ name: 'Plan' })
    const long = 'x'.repeat(1000)
    store.apply(board.id, [{ op: 'put', item: { ...note(long), color: 'neon' as never, x: Number.NaN } }], { actor: 'you' })
    const item = store.getBoard(board.id).items[0]!
    assert.ok(item.kind === 'note')
    assert.equal(item.text.length, 280)
    assert.equal(item.color, 'yellow')
    assert.equal(item.x, 0)
    assert.throws(() => store.apply(board.id, [{ op: 'put', item: { kind: 'bogus' } as never }], { actor: 'you' }), InvalidChange)
    // A patch can't change what an item is.
    store.apply(board.id, [{ op: 'patch', id: item.id, fields: { kind: 'arrow' } }], { actor: 'you' })
    assert.equal(store.getBoard(board.id).items[0]!.kind, 'note')
  })

  test('refuses arrows to nothing and keeps the batch atomic', () => {
    const { store } = freshStore()
    const board = store.createBoard({ name: 'Plan' })
    assert.throws(
      () => store.apply(board.id, [{ op: 'put', item: note('a', 0, 0, { id: 'a' }) }, { op: 'put', item: { kind: 'arrow', from: 'a', to: 'missing' } }], { actor: 'you' }),
      InvalidChange
    )
    assert.equal(store.getBoard(board.id).items.length, 0, 'the note in the refused batch was not written')
  })

  test('deleting an item takes its arrows and frees its group members', () => {
    const { store } = freshStore()
    const board = store.createBoard({ name: 'Plan' })
    store.apply(
      board.id,
      [
        { op: 'put', item: { id: 'g', kind: 'group', title: 'G', x: 0, y: 0, w: 500, h: 300 } },
        { op: 'put', item: note('a', 20, 60, { id: 'a', group: 'g' }) },
        { op: 'put', item: note('b', 260, 60, { id: 'b' }) },
        { op: 'put', item: { id: 'ab', kind: 'arrow', from: 'a', to: 'b' } }
      ],
      { actor: 'you' }
    )
    store.apply(board.id, [{ op: 'del', id: 'b' }, { op: 'del', id: 'g' }], { actor: 'you' })
    const items = store.getBoard(board.id).items
    assert.deepEqual(items.map(i => i.id), ['a'])
    assert.equal('group' in items[0]! ? items[0].group : undefined, undefined)
  })

  test('groups sit behind everything else', () => {
    const { store } = freshStore()
    const board = store.createBoard({ name: 'Plan' })
    store.apply(board.id, [{ op: 'put', item: note('a', 0, 0, { id: 'a' }) }, { op: 'put', item: { id: 'g', kind: 'group', title: 'G', x: 0, y: 0, w: 300, h: 300 } }], { actor: 'you' })
    const items = store.getBoard(board.id).items
    assert.equal(items[0]!.id, 'g', 'sorted by z, the group comes first')
  })
})

describe('board store: undo and redo', () => {
  test('undo and redo walk the batches in order', () => {
    const { store } = freshStore()
    const board = store.createBoard({ name: 'Plan' })
    const { ids } = store.apply(board.id, [{ op: 'put', item: note('one') }], { actor: 'you' })
    store.apply(board.id, [{ op: 'patch', id: ids[0]!, fields: { text: 'two' } }], { actor: 'you' })
    store.apply(board.id, [{ op: 'put', item: note('three', 300) }], { actor: 'you' })
    const text = () => store.getBoard(board.id).items.map(i => (i.kind === 'note' ? i.text : '')).join(',')

    assert.equal(text(), 'two,three')
    store.undo(board.id)
    assert.equal(text(), 'two')
    store.undo(board.id)
    assert.equal(text(), 'one')
    store.redo(board.id)
    assert.equal(text(), 'two')
    store.redo(board.id)
    assert.equal(text(), 'two,three')
    assert.equal(store.redo(board.id).done, false)
  })

  test('a new edit after undo drops the redo branch', () => {
    const { store } = freshStore()
    const board = store.createBoard({ name: 'Plan' })
    store.apply(board.id, [{ op: 'put', item: note('one') }], { actor: 'you' })
    store.undo(board.id)
    assert.equal(store.history(board.id).canRedo, true)
    store.apply(board.id, [{ op: 'put', item: note('other') }], { actor: 'you' })
    assert.equal(store.history(board.id).canRedo, false)
  })

  test('undo of a delete brings back the arrows it took', () => {
    const { store } = freshStore()
    const board = store.createBoard({ name: 'Plan' })
    store.apply(board.id, [{ op: 'put', item: note('a', 0, 0, { id: 'a' }) }, { op: 'put', item: note('b', 300, 0, { id: 'b' }) }, { op: 'put', item: { id: 'ab', kind: 'arrow', from: 'a', to: 'b' } }], { actor: 'you' })
    store.apply(board.id, [{ op: 'del', id: 'a' }], { actor: 'you' })
    assert.equal(store.getBoard(board.id).items.length, 1)
    store.undo(board.id)
    assert.deepEqual(store.getBoard(board.id).items.map(i => i.id).sort(), ['a', 'ab', 'b'])
  })

  test('undo leaves alone an item someone changed since, outside the undo stack', () => {
    const { store } = freshStore()
    const board = store.createBoard({ name: 'Plan' })
    const { ids } = store.apply(board.id, [{ op: 'put', item: note('mine') }], { actor: 'you' })
    store.apply(board.id, [{ op: 'patch', id: ids[0]!, fields: { text: 'agent progress' } }], { actor: 'agent', undoable: false })
    const result = store.undo(board.id)
    assert.equal(result.skipped, 1)
    const item = store.getBoard(board.id).items[0]!
    assert.equal(item.kind === 'note' && item.text, 'agent progress')
  })

  test('the first layout of a new board is not an undo step', () => {
    const { store } = freshStore()
    const board = store.createBoard({ name: 'Plan' }, [note('laid out')])
    assert.equal(store.history(board.id).canUndo, false)
    assert.equal(board.items.length, 1)
  })
})

describe('board store: proposals', () => {
  const setup = () => {
    const { store } = freshStore()
    const board = store.createBoard({ name: 'Retro' }, [
      { id: 'n1', ...note('slow deploys', 0, 0) },
      { id: 'n2', ...note('flaky tests', 240, 0) },
      { id: 'n3', ...note('no on-call docs', 480, 0) }
    ])
    return { store, board }
  }

  test('a proposal changes nothing until accepted', () => {
    const { store, board } = setup()
    const proposal = store.propose(board.id, {
      from: 'claude',
      summary: 'Group the CI pain',
      items: [{ kind: 'group', title: 'CI', notes: ['n1', 'n2'], reason: 'Both slow the pipeline' }]
    })
    assert.equal(store.getBoard(board.id).items.length, 3)
    assert.equal(store.listBoards()[0]!.pending, 1)
    store.accept(proposal.items[0]!.id)
    const items = store.getBoard(board.id).items
    const group = items.find(i => i.kind === 'group')!
    assert.equal(group.kind === 'group' && group.title, 'CI')
    for (const id of ['n1', 'n2']) {
      const member = items.find(i => i.id === id)!
      assert.equal('group' in member && member.group, group.id)
    }
    assert.equal(store.listBoards()[0]!.pending, 0)
  })

  test('every proposed change needs a reason and real targets', () => {
    const { store, board } = setup()
    assert.throws(() => store.propose(board.id, { from: 'claude', summary: 's', items: [{ kind: 'note', text: 'x', reason: '  ' }] }), /reason/)
    assert.throws(() => store.propose(board.id, { from: 'claude', summary: 's', items: [{ kind: 'group', title: 'G', notes: ['n1', 'ghost'], reason: 'r' }] }), /ghost/)
    assert.throws(() => store.propose(board.id, { from: 'claude', summary: 's', items: [{ kind: 'result', note: 'ghost', title: 't', body: 'b', reason: 'r' }] }), /ghost/)
  })

  test('accepting checks again against the live board', () => {
    const { store, board } = setup()
    const proposal = store.propose(board.id, { from: 'claude', summary: 's', items: [{ kind: 'result', note: 'n3', title: 'Draft', body: 'On-call doc draft', reason: 'You asked' }] })
    store.apply(board.id, [{ op: 'del', id: 'n3' }], { actor: 'you' })
    assert.throws(() => store.accept(proposal.items[0]!.id), /n3/)
  })

  test('a result lands as a card beside its note, clear of other items', () => {
    const { store, board } = setup()
    const proposal = store.propose(board.id, { from: 'claude', summary: 's', items: [{ kind: 'result', note: 'n1', title: 'Fix', body: 'Cache the build', reason: 'r' }] })
    store.accept(proposal.items[0]!.id)
    const card = store.getBoard(board.id).items.find(i => i.kind === 'card')!
    assert.ok(card.kind === 'card')
    assert.equal(card.for, 'n1')
    assert.ok(card.x >= 200, 'right of its note')
    const others = store.getBoard(board.id).items.filter(i => i.kind === 'note')
    for (const other of others) {
      if (other.kind !== 'note') continue
      const clear = card.x >= other.x + other.w || card.x + card.w <= other.x || card.y >= other.y + other.h || card.y + card.h <= other.y
      assert.ok(clear, `card overlaps ${other.id}`)
    }
  })

  test('skip, and take back an accepted change even after later edits', () => {
    const { store, board } = setup()
    const proposal = store.propose(board.id, {
      from: 'claude',
      summary: 's',
      items: [
        { kind: 'note', text: 'add a runbook', reason: 'r1' },
        { kind: 'action', text: 'write the runbook', owner: 'Ana', reason: 'r2' }
      ]
    })
    const [first, second] = proposal.items
    store.accept(first!.id)
    store.skip(second!.id)
    store.apply(board.id, [{ op: 'put', item: note('unrelated', 2000, 2000) }], { actor: 'you' })
    store.takeBack(first!.id)
    const texts = store.getBoard(board.id).items.map(i => (i.kind === 'note' ? i.text : ''))
    assert.ok(!texts.includes('add a runbook'))
    assert.ok(texts.includes('unrelated'), 'the later edit stays')
    assert.equal(store.proposals(board.id).length, 0, 'nothing left to decide or take back')
  })

  test('take back refuses when the accepted item was edited since', () => {
    const { store, board } = setup()
    const proposal = store.propose(board.id, { from: 'claude', summary: 's', items: [{ kind: 'note', text: 'idea', reason: 'r' }] })
    const { ids } = store.accept(proposal.items[0]!.id)
    store.apply(board.id, [{ op: 'patch', id: ids[0]!, fields: { text: 'my edit' } }], { actor: 'you' })
    assert.throws(() => store.takeBack(proposal.items[0]!.id), /changed/)
    const kept = store.getBoard(board.id).items.find(i => i.id === ids[0])!
    assert.equal(kept.kind === 'note' && kept.text, 'my edit')
  })
})

describe('board store: shared database', () => {
  test('a second process sees writes through the clock', () => {
    const { store, path } = freshStore()
    const other = new BoardStore(openDb(path))
    const before = other.clock()
    store.createBoard({ name: 'Seen elsewhere' })
    assert.ok(other.clock() > before)
    assert.equal(other.findBoard('seen')!.name, 'Seen elsewhere')
  })
})

describe('board store: grouping placement', () => {
  test('members already together are framed where they are', () => {
    const { store } = freshStore()
    const board = store.createBoard({ name: 'G' }, [{ id: 'a', ...note('a', 0, 0) }, { id: 'b', ...note('b', 224, 0) }])
    const p = store.propose(board.id, { from: 'claude', summary: 's', items: [{ kind: 'group', title: 'AB', notes: ['a', 'b'], reason: 'r' }] })
    store.accept(p.items[0]!.id)
    const items = store.getBoard(board.id).items
    assert.deepEqual(items.filter(i => i.kind === 'note').map(i => (i.kind === 'note' ? [i.x, i.y] : [])), [[0, 0], [224, 0]])
  })

  test('scattered members are gathered into open space, clear of everything else', () => {
    const { store } = freshStore()
    const board = store.createBoard({ name: 'G' }, [
      { id: 'a', ...note('a', 0, 0) },
      { id: 'mid', ...note('in the way', 400, 300) },
      { id: 'b', ...note('b', 800, 600) },
      { id: 'g0', kind: 'group', title: 'Existing', x: 0, y: 200, w: 300, h: 300 }
    ])
    const p = store.propose(board.id, { from: 'claude', summary: 's', items: [{ kind: 'group', title: 'AB', notes: ['a', 'b'], reason: 'r' }] })
    store.accept(p.items[0]!.id)
    const items = store.getBoard(board.id).items
    const group = items.find(i => i.kind === 'group' && i.title === 'AB')!
    const box = { x: group.kind === 'group' ? group.x : 0, y: group.kind === 'group' ? group.y : 0, w: group.kind === 'group' ? group.w : 0, h: group.kind === 'group' ? group.h : 0 }
    const inside = (i: (typeof items)[number]) => 'w' in i && i.x >= box.x && i.y >= box.y && i.x + i.w <= box.x + box.w && i.y + i.h <= box.y + box.h
    const hits = (i: (typeof items)[number]) => 'w' in i && i.x < box.x + box.w && box.x < i.x + i.w && i.y < box.y + box.h && box.y < i.y + i.h
    assert.ok(inside(items.find(i => i.id === 'a')!) && inside(items.find(i => i.id === 'b')!), 'both members inside the frame')
    assert.ok(!hits(items.find(i => i.id === 'mid')!), 'the unrelated note is outside the frame')
    assert.ok(!hits(items.find(i => i.id === 'g0')!), 'the frame does not cover another group')
    // And one take-back puts everything where it was.
    store.takeBack(p.items[0]!.id)
    const a = store.getBoard(board.id).items.find(i => i.id === 'a')!
    assert.ok(a.kind === 'note' && a.x === 0 && a.y === 0 && !a.group)
  })
})

describe('arrow evidence', () => {
  test('an arrow keeps the evidence that backs it, cleaned like a card\'s', () => {
    const { store } = freshStore()
    const board = store.createBoard({ name: 'B' }, [
      { id: 'a', kind: 'note', text: 'a', color: 'yellow', x: 0, y: 0, w: 100, h: 100 },
      { id: 'b', kind: 'note', text: 'b', color: 'yellow', x: 200, y: 0, w: 100, h: 100 },
      { id: 'ab', kind: 'arrow', from: 'a', to: 'b', label: 'uses (2 imports)', evidence: ['dep:1', 'dep:1', 42 as never, 'git:file:x'] }
    ])
    const ab = store.getBoard(board.id).items.find(i => i.id === 'ab')!
    assert.ok(ab.kind === 'arrow')
    assert.deepEqual(ab.evidence, ['dep:1', 'git:file:x'])
  })
})
