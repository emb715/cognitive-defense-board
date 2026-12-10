import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { after, before, describe, test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { Jobs } from '../src/agents/jobs.ts'
import type { AgentRunner } from '../src/agents/runner.ts'
import { defaultAdapters } from '../src/evidence/adapters.ts'
import { EvidenceStore } from '../src/evidence/store.ts'
import { createHttpServer } from '../src/http.ts'
import { createMcpServer } from '../src/mcp.ts'
import type { ModelRunner } from '../src/model.ts'
import { createServices, type Services } from '../src/services.ts'
import { freshStore } from './helpers.ts'

const transcript = [
  'User: Port the global quests from v0. Should we add a new table for wars?',
  'Claude: No. I will reuse global_quest_desc instead of a new table, because v0 already migrates it. The trade-off is we inherit its column names.',
  'User: What breaks if two hand-ins race?',
  'Claude: The installment counter must only grow; two concurrent hand-ins could spawn the bosses twice.'
].join('\n')

const model: ModelRunner = {
  async complete(request) {
    if (request.system.includes('tough, fair senior reviewer')) return JSON.stringify({ score: 0.8, covered: ['reuse'], missed: [], wrong: [], feedback: 'Good.', study: ['E1'] })
    const pack = /<<<EVIDENCE\n([\s\S]*)\nEVIDENCE>>>/.exec(request.prompt)![1]!
    const handles = [...pack.matchAll(/\[(E\d+)\]/g)].map(m => m[1])
    return JSON.stringify({
      summary: 'Global quests reuse v0 tables.',
      summary_evidence: [handles[0]],
      decisions: [{ title: 'Reuse v0 tables', decided: 'Reuse global_quest_desc', alternatives: ['a new wars table'], why: 'v0 migrates it', tradeoffs: ['inherit column names'], area: 'quests', evidence: [handles[1]] }],
      invariants: [{ title: 'Counter only grows', relies_on: 'installment counter', breaks_if: 'two hand-ins race', area: 'quests', evidence: [handles[3]] }],
      risks: []
    })
  }
}
const agents: AgentRunner = { run: async () => ({ text: 'HEADLINE: ok\nbody', toolCalls: 0, tools: [], sources: [] }) }

function services(): Services {
  const { store } = freshStore()
  return createServices({ boards: store, model, agents, adapters: defaultAdapters, jobs: new Jobs() })
}

describe('MCP: a chat explains a change end to end', () => {
  test('transcript → change → collect → evidence pack → findings → board, with no model call from the server', async () => {
    const s = services()
    let modelCalls = 0
    s.model = { complete: async () => { modelCalls += 1; return '' } }
    const server = createMcpServer(s)
    const client = new Client({ name: 'chat', version: '0' })
    const [a, b] = InMemoryTransport.createLinkedPair()
    await Promise.all([server.connect(a), client.connect(b)])
    const call = async (name: string, args: Record<string, unknown> = {}) => JSON.parse(((await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }> }).content[0]!.text)

    const t = await call('transcript_add', { name: 'quests chat', text: transcript })
    const change = await call('change_create', { name: 'Global quests', scope: { transcripts: [t.id] } })
    const collected = await call('change_collect', { change: 'global quests' })
    assert.equal(collected.records, 4)
    const timeline = await call('change_timeline', { change: change.change.id })
    assert.match(timeline.records[0].cite.label, /^transcript t_/)
    const pack = await call('whathappened_evidence', { change: 'Global quests' })
    assert.match(pack.evidence, /\[E2\].*reuse global_quest_desc/)
    assert.match(pack.how_to_write_findings, /Cite\./)
    const written = await call('whathappened_write', {
      change: 'Global quests',
      findings: { summary: 'Reuse v0 tables', summary_evidence: ['E1'], decisions: [{ title: 'Reuse', decided: 'reuse the table', alternatives: ['new table'], why: 'v0 migrates it', tradeoffs: [], evidence: ['E2'] }] }
    })
    assert.equal(written.inferred_cards, 0)
    assert.ok(written.cited_cards >= 2)
    const status = await call('defense_status', { change: 'Global quests' })
    assert.equal(status.readiness, 0)
    const md = ((await client.callTool({ name: 'board_export', arguments: { board: written.board, format: 'md' } })) as { content: Array<{ text: string }> }).content[0]!.text
    assert.match(md, /_Evidence:_ `transcript t_\w+ #2`/)
    assert.equal(modelCalls, 0)
  })
})

describe('HTTP: changes, defense and exports', () => {
  let base = ''
  let close: () => void
  let s: Services
  const api = (path: string, init: RequestInit = {}) => fetch(base + path, { ...init, headers: { 'content-type': 'application/json', 'x-cdb-token': 't', ...(init.headers ?? {}) } })
  const json = async (path: string, init?: RequestInit) => (await api(path, init)).json()
  const waitFor = async (changeId: string) => {
    for (let i = 0; i < 100; i += 1) {
      const { jobs } = await json(`/api/jobs?change=${changeId}`)
      if (jobs.every((j: { state: string }) => j.state !== 'running')) return jobs
      await new Promise(r => setTimeout(r, 10))
    }
    throw new Error('job did not finish')
  }

  before(async () => {
    s = services()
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

  test('collect, explain, drill without seeing the answers, finish, brief and exports', async () => {
    const t = await json('/api/transcripts', { method: 'POST', body: JSON.stringify({ name: 'chat', text: transcript }) })
    const { change } = await json('/api/changes', { method: 'POST', body: JSON.stringify({ name: 'Quests', scope: { transcripts: [t.transcript.id] } }) })
    await json(`/api/changes/${change.id}/collect`, { method: 'POST' })
    const collected = await waitFor(change.id)
    assert.equal(collected[0].state, 'done', collected[0].error)
    const timeline = await json(`/api/changes/${change.id}/timeline?limit=2`)
    assert.equal(timeline.total, 4)
    assert.equal(timeline.records.length, 2)

    await json(`/api/changes/${change.id}/what-happened`, { method: 'POST', body: '{}' })
    const jobs = await waitFor(change.id)
    assert.equal(jobs[0].state, 'done', jobs[0].error)
    const boardId = new EvidenceStore(s.db).change(change.id).board!
    const cites = await json(`/api/boards/${boardId}/citations`)
    assert.ok(Object.values(cites.citations).some((c: any) => /^transcript /.test(c.label)))
    assert.ok(Object.values(cites.citations).some((c: any) => /^transcript /.test(c.label) && (c.by === 'you' || c.by === 'claude')), 'a session message says who spoke')
    const arrowEvidence = s.boards.getBoard(boardId).items.flatMap(i => (i.kind === 'arrow' ? (i.evidence ?? []) : []))
    for (const id of arrowEvidence) assert.ok(cites.citations[id], 'an arrow\'s evidence resolves like a card\'s')

    const { drill } = await json(`/api/changes/${change.id}/drills`, { method: 'POST', body: JSON.stringify({ count: 3 }) })
    const q = drill.questions[0]
    assert.equal(q.expected, undefined, 'the expected answer stays hidden during the drill')
    assert.equal(q.evidence, undefined)
    const graded = await json(`/api/drills/${drill.id}/answers`, { method: 'POST', body: JSON.stringify({ question: q.id, answer: 'we reuse the v0 table because it is already migrated' }) })
    assert.equal(graded.grade.verdict, 'defended')
    assert.ok(graded.question.expected, 'revealed once answered')
    assert.ok(s.boards.getBoard(boardId).items.some(i => i.kind === 'card' && i.status === 'defended'), 'one answer marks the board, with no finish needed')
    assert.equal(graded.drill.finishedAt, null, 'questions are left, so the test is only paused')
    for (const other of drill.questions.slice(1)) {
      await json(`/api/drills/${drill.id}/answers`, { method: 'POST', body: JSON.stringify({ question: other.id, answer: 'we reuse the v0 table because it is already migrated' }) })
    }
    const done = await json(`/api/drills/${drill.id}`)
    assert.ok(done.drill.finishedAt, 'the last answer finishes the test by itself')
    assert.ok(done.drill.readiness > 0)

    const brief = await api(`/api/changes/${change.id}/brief?format=md`)
    assert.match(brief.headers.get('content-disposition') ?? '', /attachment; filename="defense-brief-quests\.md"/)
    assert.match(await brief.text(), /^# Defense brief: Quests/)
    const html = await api(`/api/changes/${change.id}/brief`)
    assert.match(html.headers.get('content-disposition') ?? '', /filename="defense-brief-quests\.html"/)
    const view = await json(`/api/changes/${change.id}/brief?format=html&view=1`)
    assert.match(view.page, /<!doctype html>/)
    const key = await json(`/api/changes/${change.id}/answers`)
    assert.equal(key.answers.five.length, 5)
    assert.equal((await api(`/api/changes/${change.id}/brief?format=pdf`)).status, 400)
    for (const [format, type] of [['md', 'text/markdown'], ['csv', 'text/csv'], ['html', 'text/html']]) {
      const res = await api(`/api/boards/${boardId}/export?format=${format}`)
      assert.match(res.headers.get('content-type') ?? '', new RegExp(type!))
    }
  })

  test('agents run as jobs on a board, one per item at a time', async () => {
    const board = s.boards.createBoard({ name: 'Plan' }, [{ id: 'a1', kind: 'action', text: 'Do it', x: 0, y: 0, w: 200, h: 120 }])
    const first = await json(`/api/boards/${board.id}/hand`, { method: 'POST', body: JSON.stringify({ item: 'a1' }) })
    assert.equal(first.job.kind, 'hand')
    for (let i = 0; i < 100 && s.jobs.running('hand', { board: board.id }); i += 1) await new Promise(r => setTimeout(r, 10))
    assert.ok(s.boards.getBoard(board.id).items.some(i => i.kind === 'card' && i.for === 'a1'))
    const missing = await api(`/api/boards/${board.id}/hand`, { method: 'POST', body: JSON.stringify({ item: 'ghost' }) })
    assert.equal(missing.status, 404)
  })

  test('the home screen\'s demo button builds the demo board, with no model call', async () => {
    const calls = { n: 0 }
    const model = s.model
    s.model = { complete: async () => { calls.n++; return '{}' } } as typeof s.model
    try {
      const { board } = await json('/api/demo', { method: 'POST', body: '{}' })
      assert.ok(s.boards.getBoard(board).items.some(i => i.kind === 'card' && i.title === 'How it works'))
      const again = await json('/api/demo', { method: 'POST', body: '{}' })
      assert.notEqual(again.board, board, 'loading it again makes a fresh one')
      assert.equal(s.boards.findBoard(board), null, 'and replaces the old one')
      assert.equal(calls.n, 0)
    } finally {
      s.model = model
    }
  })

  test('deleting a change\'s board leaves the change without one, not pointing at nothing', async () => {
    const { board, change } = await json('/api/demo', { method: 'POST', body: '{}' })
    assert.equal(s.evidence.change(change).board, board)
    await json(`/api/boards/${board}`, { method: 'DELETE' })
    assert.equal(s.evidence.change(change).board, null)
  })
})
