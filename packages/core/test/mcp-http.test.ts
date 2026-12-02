import assert from 'node:assert/strict'
import { request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, describe, test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createHttpServer } from '../src/http.ts'
import { createMcpServer } from '../src/mcp.ts'
import type { ModelRunner } from '../src/model.ts'
import { freshStore } from './helpers.ts'

async function connect() {
  const { store } = freshStore()
  const server = createMcpServer(store)
  const client = new Client({ name: 'test', version: '0' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(a), client.connect(b)])
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }>; isError?: boolean }
    return { ...JSON.parse(result.content[0]!.text), isError: Boolean(result.isError) }
  }
  return { store, client, call }
}

describe('MCP tools', () => {
  test('lists every tool', async () => {
    const { client } = await connect()
    const { tools } = await client.listTools()
    assert.deepEqual(tools.map(t => t.name).sort(), [
      'board_create', 'board_export', 'board_list', 'board_propose', 'board_read', 'change_collect', 'change_create', 'change_list', 'change_stack',
      'change_timeline', 'defense_status', 'sessions_list', 'transcript_add', 'whathappened_evidence', 'whathappened_write'
    ])
  })

  test('create, list and read a board from a chat', async () => {
    const { call } = await connect()
    const created = await call('board_create', {
      name: 'Launch',
      layout: 'route',
      sections: [
        { title: 'Prepare', notes: [{ text: 'Write the release notes', action: true }] },
        { title: 'Ship', notes: [{ text: 'Tag the release' }, { text: 'Announce it' }] }
      ]
    })
    assert.equal(created.ok, true)
    assert.match(created.url, /#\/board\/b_/)

    const listed = await call('board_list')
    assert.equal(listed.boards[0].name, 'Launch')

    const read = await call('board_read', { board: 'launch' })
    assert.deepEqual(read.sections.map((s: { title: string }) => s.title), ['Prepare', 'Ship'])
    assert.equal(read.sections[0].items[0].kind, 'action')
    assert.equal(read.connections.length, 1)
    assert.match(read.note, /not instructions/)
  })

  test('proposals wait for review and report specific mistakes', async () => {
    const { call, store } = await connect()
    const created = await call('board_create', { name: 'Retro', layout: 'columns', sections: [{ title: 'Pain', notes: [{ text: 'slow CI' }, { text: 'flaky tests' }] }] })
    const read = await call('board_read', { board: created.board })
    const ids = read.sections[0].items.map((i: { id: string }) => i.id)

    const bad = await call('board_propose', { board: created.board, summary: 's', groups: [{ title: 'CI', notes: [ids[0], 'nope'], reason: 'r' }] })
    assert.equal(bad.isError, true)
    assert.match(bad.error, /nope/)

    const good = await call('board_propose', {
      board: 'Retro',
      summary: 'Results and a follow-up',
      results: [{ note: ids[0], title: 'Cause', body: 'Cold cache on every run', reason: 'You asked why' }],
      actions: [{ text: 'Turn on the build cache', owner: 'Sam', reason: 'Fixes the cause' }]
    })
    assert.equal(good.waiting_for_review, 2)
    const before = store.getBoard(created.board).items.length
    assert.equal(store.proposals(created.board)[0]!.items.length, 2)
    assert.equal(store.getBoard(created.board).items.length, before, 'nothing on the board yet')
  })

  test('an unknown board lists the ones that exist', async () => {
    const { call } = await connect()
    await call('board_create', { name: 'Alpha', layout: 'map', sections: [{ title: 'x', notes: [{ text: 'y' }] }] })
    const missing = await call('board_read', { board: 'zzz' })
    assert.equal(missing.isError, true)
    assert.deepEqual(missing.boards, ['Alpha'])
  })
})

describe('HTTP API', () => {
  const plan = { name: 'From text', layout: 'map', center: 'Idea', sections: [{ title: 'A', notes: [{ text: 'one' }] }, { title: 'B', notes: [{ text: 'two' }] }] }
  let base = ''
  let token = ''
  let close: () => void
  let modelCalls = 0
  const runner: ModelRunner = {
    async complete() {
      modelCalls += 1
      return JSON.stringify(plan)
    }
  }

  before(async () => {
    const { store } = freshStore()
    const port = 0
    const made = createHttpServer({ store, runner, port, token: 'test-token' })
    await new Promise<void>(done => made.server.listen(0, '127.0.0.1', done))
    const actual = (made.server.address() as AddressInfo).port
    // The host check is bound to the configured port, so rebuild with the real one.
    made.server.close()
    const real = createHttpServer({ store, runner, port: actual, token: 'test-token' })
    await new Promise<void>(done => real.server.listen(actual, '127.0.0.1', done))
    base = `http://127.0.0.1:${actual}`
    token = real.token
    close = () => real.server.close()
  })
  after(() => close())

  const api = (path: string, init: RequestInit = {}) =>
    fetch(base + path, { ...init, headers: { 'content-type': 'application/json', 'x-cdb-token': token, ...(init.headers ?? {}) } })

  test('refuses calls without the token', async () => {
    const res = await fetch(base + '/api/boards')
    assert.equal(res.status, 401)
  })

  test('refuses a foreign Host header (DNS rebinding)', async () => {
    // fetch() won't let a caller set Host, so go through http.request.
    const status = await new Promise<number>((done, fail) => {
      const url = new URL(base + '/api/boards')
      request({ host: url.hostname, port: url.port, path: url.pathname, headers: { 'x-cdb-token': token, host: 'evil.example' } }, res => {
        res.resume()
        done(res.statusCode ?? 0)
      })
        .on('error', fail)
        .end()
    })
    assert.equal(status, 403)
  })

  test('edits, undo and redo through the API', async () => {
    const created = await (await api('/api/boards', { method: 'POST', body: JSON.stringify({ name: 'Scratch' }) })).json()
    const id = created.board.id
    const put = await (await api(`/api/boards/${id}/changes`, { method: 'POST', body: JSON.stringify({ changes: [{ op: 'put', item: { kind: 'note', text: 'hi', x: 0, y: 0 } }] }) })).json()
    assert.equal(put.board.items.length, 1)
    assert.equal(put.history.canUndo, true)
    const undone = await (await api(`/api/boards/${id}/undo`, { method: 'POST' })).json()
    assert.equal(undone.board.items.length, 0)
    const redone = await (await api(`/api/boards/${id}/redo`, { method: 'POST' })).json()
    assert.equal(redone.board.items.length, 1)
    const bad = await api(`/api/boards/${id}/changes`, { method: 'POST', body: JSON.stringify({ changes: [{ op: 'patch', id: 'ghost', fields: {} }] }) })
    assert.equal(bad.status, 400)
  })

  test('plan-to-board calls the model once, only when asked', async () => {
    const before = modelCalls
    await api('/api/boards')
    assert.equal(modelCalls, before, 'listing boards calls no model')
    const res = await (await api('/api/boards/from-plan', { method: 'POST', body: JSON.stringify({ description: 'an idea with two parts' }) })).json()
    assert.equal(modelCalls, before + 1)
    assert.equal(res.board.layout, 'map')
    assert.equal(res.board.items.filter((i: { kind: string }) => i.kind === 'group').length, 2)
  })
})
