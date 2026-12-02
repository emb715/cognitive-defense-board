import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { describe, test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { Jobs } from '../src/agents/jobs.ts'
import { collectChange, type Adapters } from '../src/evidence/collect.ts'
import { EvidenceStore } from '../src/evidence/store.ts'
import type { ChangeScope, EvidenceRecord } from '../src/evidence/types.ts'
import { createHttpServer } from '../src/http.ts'
import { createMcpServer } from '../src/mcp.ts'
import type { ModelRunner } from '../src/model.ts'
import { createServices } from '../src/services.ts'
import { explainStack, stackOf, stackOrder, type StackPr } from '../src/whathappened/stack.ts'
import { freshStore, note } from './helpers.ts'

type Pr = { number: number; title: string; head: string; base: string; mergedAt: string }

const STACK: Pr[] = [
  // Merged after #298 on paper, but #298 is built on its branch: dependency beats date.
  { number: 291, title: 'feat(server): global quest rules', head: 'quest-rules', base: 'main', mergedAt: '2026-11-29T10:00:00Z' },
  { number: 298, title: 'feat(server): wire global quests', head: 'quest-wiring', base: 'quest-rules', mergedAt: '2026-11-28T10:00:00Z' }
]

const prRecord = (pr: Pr): EvidenceRecord => ({
  id: `gh:pr:o/r#${pr.number}`,
  source: 'github',
  kind: 'pr',
  at: Date.parse(pr.mergedAt),
  ref: { kind: 'github', url: `https://github.com/o/r/pull/${pr.number}`, repo: 'o/r', number: pr.number },
  title: `#${pr.number} ${pr.title}`,
  text: `Body of ${pr.number}`,
  meta: { number: pr.number, head: pr.head, base: pr.base, mergedAt: pr.mergedAt, createdAt: pr.mergedAt, commits: [] }
})

/** GitHub returns the PRs a scope names; every other source returns nothing. */
function fakeAdapters(prs: Pr[] = STACK): Adapters & { calls: number[][] } {
  const calls: number[][] = []
  const none = <S extends 'git' | 'claude-code' | 'transcript'>(source: S) => ({ source, collect: async () => ({ records: [], links: [], warnings: [] }) })
  return {
    calls,
    git: none('git'),
    claudeCode: none('claude-code'),
    transcript: none('transcript'),
    github: {
      source: 'github',
      collect: async ({ scope }: { scope: ChangeScope }) => {
        calls.push(scope.prs ?? [])
        return { records: prs.filter(p => scope.prs?.includes(p.number)).map(prRecord), links: [], warnings: [] }
      }
    }
  }
}

/** Minimal findings: a summary naming the PR the prompt is about. */
function fakeRunner(onCall: () => void = () => {}): ModelRunner & { calls: number } {
  const runner = {
    calls: 0,
    async complete(request: { prompt: string }) {
      runner.calls += 1
      onCall()
      const n = /#(\d+)/.exec(request.prompt)?.[1] ?? '?'
      return JSON.stringify({ summary: `PR ${n} in short.`, summary_evidence: ['E1'] })
    }
  }
  return runner
}

async function setup(prs: number[] = [291, 298], adapters = fakeAdapters()) {
  const { store } = freshStore()
  const evidence = new EvidenceStore(store.db)
  const parent = evidence.createChange('Global quests', { repo: '/nowhere', prs, sessions: ['s1'], paths: ['server'] })
  await collectChange(store, evidence, parent.id, adapters)
  return { boards: store, evidence, parent, adapters }
}

const pr = (number: number, fields: Partial<StackPr> = {}): StackPr => ({ record: `r${number}`, number, title: `PR ${number}`, head: null, base: null, mergedAt: null, createdAt: null, url: null, ...fields })
const numbers = (prs: StackPr[]) => prs.map(p => p.number)

describe('stack order', () => {
  test('a PR built on another PR\'s branch comes after it, whatever the dates', () => {
    const order = stackOrder([
      pr(3, { head: 'c', base: 'b', mergedAt: '2026-11-01' }),
      pr(2, { head: 'b', base: 'a', mergedAt: '2026-11-02' }),
      pr(1, { head: 'a', base: 'main', mergedAt: '2026-11-03' })
    ])
    assert.deepEqual(numbers(order), [1, 2, 3])
  })

  test('unrelated PRs go by merge date, then opened date, then number', () => {
    const order = stackOrder([
      pr(5, { head: 'e', base: 'main', mergedAt: '2026-11-03' }),
      pr(4, { head: 'd', base: 'main', mergedAt: '2026-11-01' }),
      pr(9, { head: 'x', base: 'main', createdAt: '2026-11-02' }),
      pr(7, { head: 'y', base: 'main' }),
      pr(6, { head: 'z', base: 'main' })
    ])
    assert.deepEqual(numbers(order), [4, 9, 5, 6, 7])
  })

  test('a cycle falls back to number order', () => {
    const order = stackOrder([
      pr(12, { head: 'b', base: 'a', mergedAt: '2026-11-01' }),
      pr(11, { head: 'a', base: 'b', mergedAt: '2026-11-02' }),
      pr(10, { head: 'c', base: 'main', mergedAt: '2026-11-03' })
    ])
    assert.deepEqual(numbers(order), [10, 11, 12])
  })
})

describe('explaining a PR stack', () => {
  test('one child change and board per PR in order, and an overview that walks the stack', async () => {
    const { boards, evidence, parent, adapters } = await setup()
    const runner = fakeRunner()
    const progress: string[] = []
    const stack = await explainStack({ boards, evidence, runner, adapters }, parent.id, { onProgress: t => progress.push(t) })

    assert.equal(runner.calls, 2, 'one model call per PR')
    assert.deepEqual(stack.children.map(c => c.pr), [291, 298])
    assert.deepEqual(stack.children.map(c => c.name), ['#291 feat(server): global quest rules', '#298 feat(server): wire global quests'])
    const child = evidence.change(stack.children[1]!.change)
    assert.deepEqual(child.scope, { repo: '/nowhere', prs: [298], sessions: ['s1'], paths: ['server'] })
    assert.deepEqual(adapters.calls.slice(1), [[291], [298]], 'each child collected its own PR')
    for (const c of stack.children) {
      assert.ok(c.board)
      const summary = boards.getBoard(c.board).items.find(i => i.kind === 'card' && i.role === 'summary')
      assert.match(summary && summary.kind === 'card' ? summary.body : '', new RegExp(`PR ${c.pr} in short`))
    }
    assert.equal(evidence.change(parent.id).board, null, 'the parent keeps its own board slot')
    assert.ok(progress.some(p => p.startsWith('PR 2 of 2: #298')))

    const overview = boards.getBoard(stack.board!)
    assert.equal(overview.name, 'PR stack: Global quests')
    const group = overview.items.find(i => i.kind === 'group')
    assert.ok(group && group.kind === 'group' && group.title === 'PR stack')
    const cards = overview.items.filter(i => i.kind === 'card').sort((a, b) => (a as { x: number }).x - (b as { x: number }).x)
    assert.deepEqual(cards.map(c => c.kind === 'card' && c.title), ['#291 feat(server): global quest rules', '#298 feat(server): wire global quests'])
    const second = cards[1]!
    assert.ok(second.kind === 'card')
    assert.deepEqual(second.evidence, ['gh:pr:o/r#298'])
    assert.equal(second.role, 'summary')
    assert.equal(second.group, group.id)
    assert.match(second.body, /PR 298 in short\./)
    assert.match(second.body, /quest-rules → quest-wiring, merged 2026-11-28/)
    assert.match(second.body, new RegExp(`Board: #/board/${stack.children[1]!.board}`))
    const arrows = overview.items.filter(i => i.kind === 'arrow')
    assert.equal(arrows.length, 1)
    assert.ok(arrows[0]!.kind === 'arrow' && arrows[0]!.from === cards[0]!.id && arrows[0]!.to === second.id && arrows[0]!.label === 'builds on')
    assert.ok(overview.items.some(i => i.kind === 'text' && i.text === 'PR stack: Global quests'))
  })

  test('PRs not built on each other are joined by "then"', async () => {
    const flat = STACK.map(p => ({ ...p, base: 'main' }))
    const { boards, evidence, parent, adapters } = await setup([291, 298], fakeAdapters(flat))
    const stack = await explainStack({ boards, evidence, runner: fakeRunner(), adapters }, parent.id)
    assert.deepEqual(stack.children.map(c => c.pr), [298, 291], 'by merge date')
    const arrow = boards.getBoard(stack.board!).items.find(i => i.kind === 'arrow')
    assert.ok(arrow && arrow.kind === 'arrow' && arrow.label === 'then')
  })

  test('a re-run reuses the children and replaces only what it placed', async () => {
    const { boards, evidence, parent, adapters } = await setup()
    const runner = fakeRunner()
    const first = await explainStack({ boards, evidence, runner, adapters }, parent.id)
    boards.apply(first.board!, [{ op: 'put', item: { id: 'mine', ...note('ask Ana about the boss spawn') } }], { actor: 'you' })

    const second = await explainStack({ boards, evidence, runner, adapters }, parent.id)
    assert.equal(runner.calls, 4)
    assert.deepEqual(second.children.map(c => c.change), first.children.map(c => c.change), 'same child changes')
    assert.deepEqual(second.children.map(c => c.board), first.children.map(c => c.board), 'same child boards')
    assert.equal(second.board, first.board, 'same overview board')
    assert.equal(evidence.listChanges().length, 3, 'no duplicate children')

    const overview = boards.getBoard(second.board!)
    assert.ok(overview.items.some(i => i.id === 'mine'), 'the person\'s note stays')
    assert.equal(overview.items.filter(i => i.kind === 'group').length, 1)
    assert.equal(overview.items.filter(i => i.kind === 'card').length, 2)
    assert.equal(overview.items.filter(i => i.kind === 'arrow').length, 1)
    assert.equal(overview.items.filter(i => i.kind === 'text').length, 1)
  })

  test('stops between PRs when asked', async () => {
    const { boards, evidence, parent, adapters } = await setup()
    const stop = new AbortController()
    const runner = fakeRunner(() => stop.abort())
    await assert.rejects(explainStack({ boards, evidence, runner, adapters }, parent.id, { signal: stop.signal }), /Stopped/)
    assert.equal(runner.calls, 1)
    const stack = stackOf(evidence, parent.id)
    assert.deepEqual(stack.children.map(c => c.pr), [291], 'the second PR was never started')
    assert.equal(stack.board, null, 'no overview')
  })

  test('refuses a change with fewer than two PRs collected', async () => {
    const { boards, evidence, parent, adapters } = await setup([291])
    const runner = fakeRunner()
    await assert.rejects(explainStack({ boards, evidence, runner, adapters }, parent.id), /at least two PRs/)
    assert.equal(runner.calls, 0)
    assert.deepEqual(stackOf(evidence, parent.id), { parent: parent.id, board: null, children: [] })
  })
})

describe('HTTP and MCP: the stack', () => {
  test('POST starts the job, GET lists the children, change_stack reads them', async () => {
    const { store } = freshStore()
    const adapters = fakeAdapters()
    const s = createServices({ boards: store, model: fakeRunner(), adapters, jobs: new Jobs() })
    // The server checks the Host header against its port, so learn a free port first.
    const probe = createHttpServer({ services: s, port: 0, token: 't' })
    await new Promise<void>(done => probe.server.listen(0, '127.0.0.1', done))
    const port = (probe.server.address() as AddressInfo).port
    probe.server.close()
    const http = createHttpServer({ services: s, port, token: 't' })
    await new Promise<void>(done => http.server.listen(port, '127.0.0.1', done))
    const base = `http://127.0.0.1:${port}`
    const json = async (path: string, init: RequestInit = {}) => {
      const res = await fetch(base + path, { ...init, headers: { 'content-type': 'application/json', 'x-cdb-token': 't' } })
      return { status: res.status, body: await res.json() }
    }
    const waitFor = async (id: string) => {
      for (let i = 0; i < 200; i += 1) {
        const { body } = await json(`/api/jobs?change=${id}`)
        if (body.jobs.every((j: { state: string }) => j.state !== 'running')) return body.jobs
        await new Promise(r => setTimeout(r, 10))
      }
      throw new Error('job did not finish')
    }
    try {
      const { body: created } = await json('/api/changes', { method: 'POST', body: JSON.stringify({ name: 'Quests', scope: { repo: '/nowhere', prs: [291, 298] } }) })
      const id = created.change.id
      const early = await json(`/api/changes/${id}/stack`, { method: 'POST' })
      assert.equal(early.status, 400, 'nothing collected yet')

      await json(`/api/changes/${id}/collect`, { method: 'POST' })
      await waitFor(id)
      const before = await json(`/api/changes/${id}/stack`)
      assert.deepEqual(before.body.prs.map((p: StackPr) => p.number), [291, 298])
      assert.deepEqual(before.body.children, [])

      const started = await json(`/api/changes/${id}/stack`, { method: 'POST' })
      assert.equal(started.body.job.kind, 'stack')
      const jobs = await waitFor(id)
      assert.equal(jobs[0].state, 'done', jobs[0].error)
      const after = await json(`/api/changes/${id}/stack`)
      assert.deepEqual(after.body.children.map((c: { pr: number }) => c.pr), [291, 298])
      assert.ok(after.body.board)

      const server = createMcpServer(s)
      const client = new Client({ name: 'chat', version: '0' })
      const [a, b] = InMemoryTransport.createLinkedPair()
      await Promise.all([server.connect(a), client.connect(b)])
      const result = await client.callTool({ name: 'change_stack', arguments: { change: 'Quests' } })
      const read = JSON.parse((result as { content: Array<{ text: string }> }).content[0]!.text)
      assert.deepEqual(read.children.map((c: { pr: number }) => c.pr), [291, 298])
      assert.equal(read.overview.board, after.body.board)
      assert.match(read.children[0].url, /#\/board\//)
    } finally {
      http.server.close()
    }
  })
})

describe('stack order from commits', () => {
  test('a PR that carries all of another PR\'s commits builds on it, even from one branch', async () => {
    const { buildsOn, stackOrder } = await import('../src/whathappened/stack.ts')
    const pr = (number: number, commits: string[], mergedAt: string) => ({ record: `r${number}`, number, title: `t${number}`, head: 'claude/thread', base: 'main', mergedAt, createdAt: null, url: null, commits })
    const rules = pr(291, ['a', 'b'], '2026-11-30T20:13:00Z')
    const wiring = pr(298, ['a', 'b', 'c'], '2026-11-30T20:45:00Z')
    const other = pr(300, ['x'], '2026-11-30T20:30:00Z')
    assert.equal(buildsOn(wiring, rules), true)
    assert.equal(buildsOn(rules, wiring), false)
    assert.equal(buildsOn(other, rules), false)
    assert.equal(buildsOn(pr(1, ['a'], ''), pr(2, ['a'], '')), false, 'the same commits are not building on')
    assert.deepEqual(stackOrder([wiring, other, rules]).map(p => p.number), [291, 300, 298])
  })
})
