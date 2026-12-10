import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { after, before, describe, test } from 'node:test'
import { splitReply } from '../src/agents/comments.ts'
import { Jobs } from '../src/agents/jobs.ts'
import type { AgentRequest, AgentRunner } from '../src/agents/runner.ts'
import { createHttpServer } from '../src/http.ts'
import { createServices, type Services } from '../src/services.ts'
import { freshStore, note } from './helpers.ts'

describe('comments over HTTP, and @claude answering in the thread', () => {
  let base = ''
  let close: () => void
  let s: Services
  const asked: AgentRequest[] = []
  let answer = 'Because the session cookie is httpOnly.'
  /** While set, the agent waits for it: a run still in progress. */
  let hold: Promise<void> | null = null
  const agents: AgentRunner = {
    run: async request => {
      asked.push(request)
      await hold
      return { text: answer, toolCalls: 0, tools: [], sources: [] }
    }
  }
  const api = (path: string, body?: unknown) =>
    fetch(base + path, { method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : JSON.stringify(body), headers: { 'content-type': 'application/json', 'x-cdb-token': 't' } })
  const json = async (path: string, body?: unknown) => (await api(path, body)).json()
  const settle = async () => {
    for (let i = 0; i < 200 && s.jobs.running('comment'); i += 1) await new Promise(r => setTimeout(r, 10))
  }

  before(async () => {
    const { store } = freshStore()
    s = createServices({ boards: store, agents, model: { complete: async () => { throw new Error('no model calls here') } }, jobs: new Jobs() })
    const probe = createHttpServer({ services: s, port: 0, token: 't' })
    await new Promise<void>(done => probe.server.listen(0, '127.0.0.1', done))
    const port = (probe.server.address() as AddressInfo).port
    probe.server.close()
    const real = createHttpServer({ services: s, port, token: 't' })
    await new Promise<void>(done => real.server.listen(port, '127.0.0.1', done))
    base = `http://127.0.0.1:${port}`
    close = () => real.server.close()
  })
  after(() => close())

  test('write, reply and resolve; the board view carries open threads; no mention, no agent', async () => {
    const board = s.boards.createBoard({ name: 'Auth' }, [{ id: 'i_cookie', ...note('Session cookie') }])
    const created = await json(`/api/boards/${board.id}/comments`, { item: 'i_cookie', text: 'Why a cookie and not a token?' })
    assert.equal(created.job, undefined)
    assert.equal(created.thread.item, 'i_cookie')
    const replied = await json(`/api/comment-threads/${created.thread.id}/replies`, { text: 'Noting for later.' })
    assert.equal(replied.thread.comments.length, 2)
    assert.equal((await json(`/api/boards/${board.id}`)).comments.length, 1)

    const resolved = await json(`/api/comment-threads/${created.thread.id}/resolve`, { resolved: true })
    assert.equal(resolved.thread.resolved, true)
    assert.equal((await json(`/api/boards/${board.id}`)).comments.length, 0)
    assert.equal((await json(`/api/boards/${board.id}/comments?resolved=true`)).threads.length, 1)
    assert.equal((await json(`/api/boards/${board.id}/comments?resolved=all&item=i_cookie`)).threads.length, 1)
    assert.equal(asked.length, 0)

    assert.equal((await api(`/api/boards/${board.id}/comments`, { item: 'ghost', text: 'x' })).status, 404)
    assert.equal((await api(`/api/boards/${board.id}/comments`, { text: ' ' })).status, 400)
    assert.equal((await api('/api/comment-threads/c_nope/replies', { text: 'x' })).status, 404)
  })

  test('@claude starts one agent that reads the item and thread, then replies in it', async () => {
    const board = s.boards.createBoard({ name: 'Auth 2' }, [{ id: 'i_cookie', ...note('Session cookie') }])
    answer = 'Because the session cookie is httpOnly.'
    let release = () => {}
    hold = new Promise(done => (release = done))
    const created = await json(`/api/boards/${board.id}/comments`, { item: 'i_cookie', text: '@claude why a cookie?' })
    assert.equal(created.job.kind, 'comment')
    assert.equal(created.job.thread, created.thread.id)
    // The same thread can't have two agents on it at once.
    assert.equal((await api(`/api/comment-threads/${created.thread.id}/replies`, { text: '@claude and also?' })).status, 400)
    hold = null
    release()
    await settle()
    const request = asked.at(-1)!
    assert.match(request.prompt, /Session cookie/)
    assert.match(request.prompt, /Person: @claude why a cookie\?/)
    const thread = s.comments.thread(created.thread.id)
    assert.deepEqual(thread.comments.map(c => c.author), ['you', 'claude'])
    assert.match(thread.comments.at(-1)!.text, /httpOnly/)
    assert.equal(s.boards.proposals(board.id).length, 0)
  })

  test('changes the agent wants become a proposal from the comment, linked both ways; the board is untouched', async () => {
    const board = s.boards.createBoard({ name: 'Auth 3' }, [{ id: 'i_cookie', ...note('Session cookie') }])
    const before = s.boards.getBoard(board.id).rev
    answer = 'Yes, the expiry is missing.\n\n```json\n{"summary": "Note the expiry", "changes": [{"kind": "note", "text": "Cookie expires after 14 days", "reason": "asked in a comment"}]}\n```'
    const created = await json(`/api/boards/${board.id}/comments`, { text: 'Is anything missing? @claude' })
    await settle()
    const reply = s.comments.thread(created.thread.id).comments.at(-1)!
    assert.ok(reply.proposal)
    assert.doesNotMatch(reply.text, /```/)
    assert.match(reply.text, /wait in Suggestions/)
    const [proposal] = s.boards.proposals(board.id)
    assert.equal(proposal!.id, reply.proposal)
    assert.equal(proposal!.from, 'comment')
    assert.equal(proposal!.thread, created.thread.id)
    assert.equal(s.boards.getBoard(board.id).rev, before)

    // A suggestion that does not fit the board is explained in the reply, not applied.
    answer = 'Group them.\n```json\n{"summary": "x", "changes": [{"kind": "group", "title": "Auth", "notes": ["i_cookie", "ghost"], "reason": "r"}]}\n```'
    await json(`/api/comment-threads/${created.thread.id}/replies`, { text: '@claude group them' })
    await settle()
    const last = s.comments.thread(created.thread.id).comments.at(-1)!
    assert.equal(last.proposal, undefined)
    assert.match(last.text, /did not fit/)
  })

  test('splits a reply from its suggestions block', () => {
    assert.deepEqual(splitReply('Just an answer.'), { answer: 'Just an answer.' })
    assert.equal(splitReply('Answer\n```json\nnot json\n```').suggestions, undefined)
    const split = splitReply('Answer\n```json\n{"changes": [{"kind": "note", "text": "t", "reason": "r"}]}\n```')
    assert.equal(split.answer, 'Answer')
    assert.equal(split.suggestions?.summary, 'Suggested in a comment')
    assert.equal(split.suggestions?.changes.length, 1)
  })

  test('pins a thread to a spot over HTTP, moves it, and @claude reads the cards near it', async () => {
    const board = s.boards.createBoard({ name: 'Pins' }, [
      { id: 'i_near', ...note('Retry budget', 0, 0) },
      { id: 'i_close', ...note('Backoff timer', 260, 0) },
      { id: 'i_far', ...note('Release notes', 3000, 3000) }
    ])
    const created = await json(`/api/boards/${board.id}/comments`, { at: { x: 220, y: 60 }, text: 'Is this enough?' })
    assert.deepEqual(created.thread.pin, { x: 220, y: 60 })
    assert.equal(created.thread.item, null)
    assert.deepEqual((await json(`/api/boards/${board.id}`)).comments.find((t: { id: string }) => t.id === created.thread.id).pin, { x: 220, y: 60 })

    const moved = await json(`/api/comment-threads/${created.thread.id}/move`, { x: 250, y: 70 })
    assert.deepEqual(moved.thread.pin, { x: 250, y: 70 })
    assert.equal((await api(`/api/comment-threads/${created.thread.id}/move`, { x: 'left', y: 0 })).status, 400)
    assert.equal((await api(`/api/boards/${board.id}/comments`, { at: { x: 1 }, text: 'no y' })).status, 400)
    assert.equal((await api(`/api/boards/${board.id}/comments`, { item: 'i_near', at: { x: 1, y: 1 }, text: 'both' })).status, 400)

    answer = 'Three retries is enough here.'
    const asked0 = asked.length
    await json(`/api/comment-threads/${created.thread.id}/replies`, { text: '@claude is the budget enough?' })
    await settle()
    assert.equal(asked.length, asked0 + 1)
    const request = asked.at(-1)!
    assert.match(request.prompt, /pinned to a spot on the board/)
    assert.match(request.prompt, /Near the pin:[\s\S]*Backoff timer/)
    assert.match(request.prompt, /Retry budget/)
    assert.doesNotMatch(request.prompt, /Release notes/)
    assert.match(s.comments.thread(created.thread.id).comments.at(-1)!.text, /Three retries/)
  })

  test('a pin away from every item still gives @claude the closest ones', async () => {
    const board = s.boards.createBoard({ name: 'Zoomed out' }, [
      { id: 'i_a', ...note('Refund window', 0, 0) },
      { id: 'i_b', ...note('Ledger entry', 0, 400) }
    ])
    // Far beyond the reach in board units, as a pin dropped beside a card on a zoomed-out board is.
    answer = 'The refund window.'
    const created = await json(`/api/boards/${board.id}/comments`, { at: { x: 1200, y: 40 }, text: '@claude what is this about?' })
    await settle()
    const request = asked.at(-1)!
    assert.match(request.prompt, /a little away from the items/)
    assert.match(request.prompt, /Near the pin:[\s\S]*Refund window[\s\S]*Ledger entry/)
    assert.match(s.comments.thread(created.thread.id).comments.at(-1)!.text, /refund window/)
  })
})
