import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { Jobs } from '../src/agents/jobs.ts'
import type { Adapters } from '../src/evidence/collect.ts'
import { EvidenceStore } from '../src/evidence/store.ts'
import type { ChangeScope, CommandRunner, EvidenceRecord } from '../src/evidence/types.ts'
import { createHttpServer } from '../src/http.ts'
import type { ModelRunner } from '../src/model.ts'
import { createServices, type Services } from '../src/services.ts'
import { freshStore } from './helpers.ts'

/** A home folder with one clone of acme/app under ~/projects. */
function fakeHome() {
  const home = mkdtempSync(join(tmpdir(), 'cdb-quick-'))
  const app = join(home, 'projects', 'app')
  mkdirSync(join(app, '.git'), { recursive: true })
  writeFileSync(join(app, '.git', 'config'), '[remote "origin"]\n\turl = git@github.com:acme/app.git\n')
  return { home, app }
}

const prRecord = (n: number): EvidenceRecord => ({
  id: `gh:pr:acme/app#${n}`,
  source: 'github',
  kind: 'pr',
  at: Date.parse('2026-11-01T10:00:00Z') + n,
  ref: { kind: 'github', url: `https://github.com/acme/app/pull/${n}`, repo: 'acme/app', number: n },
  title: `#${n} Global quests in the server`,
  text: 'Reuse global_quest_desc instead of a new table, because v0 already migrates it.',
  meta: { number: n }
})

/** Only GitHub has anything: the PRs the scope names, except #404. */
function fakeAdapters(): Adapters & { calls: ChangeScope[] } {
  const calls: ChangeScope[] = []
  const none = <S extends 'git' | 'claude-code' | 'transcript'>(source: S) => ({ source, collect: async () => ({ records: [], links: [], warnings: [] }) })
  return {
    calls,
    git: none('git'),
    claudeCode: none('claude-code'),
    transcript: none('transcript'),
    github: {
      source: 'github',
      collect: async ({ scope }) => {
        calls.push(scope)
        return { records: (scope.prs ?? []).filter(n => n !== 404).map(prRecord), links: [], warnings: scope.prs?.includes(404) ? ['PR #404 not found'] : [] }
      }
    }
  }
}

describe('HTTP: explain a change from one box', () => {
  let base = ''
  let close: () => void
  let s: Services
  let modelCalls = 0
  let paths: ReturnType<typeof fakeHome>
  const adapters = fakeAdapters()
  const model: ModelRunner = {
    async complete() {
      modelCalls += 1
      return JSON.stringify({ summary: 'Global quests reuse the v0 table.', summary_evidence: ['E1'] })
    }
  }
  const run: CommandRunner = async argv => {
    if (argv[0] === 'gh' && argv[1] === 'pr' && argv[2] === 'view') return { code: 0, stdout: `Title of #${argv[3]}\n`, stderr: '' }
    return { code: 1, stdout: '', stderr: 'not here' }
  }
  const api = (path: string, init: RequestInit = {}) => fetch(base + path, { ...init, headers: { 'content-type': 'application/json', 'x-cdb-token': 't' } })
  const json = async (path: string, init?: RequestInit) => (await api(path, init)).json()
  const post = (path: string, body: unknown) => json(path, { method: 'POST', body: JSON.stringify(body) })
  const waitFor = async (changeId: string) => {
    for (let i = 0; i < 200; i += 1) {
      const { jobs } = await json(`/api/jobs?change=${changeId}`)
      if (jobs.length && jobs.every((j: { state: string }) => j.state !== 'running')) return jobs
      await new Promise(r => setTimeout(r, 10))
    }
    throw new Error('job did not finish')
  }

  before(async () => {
    paths = fakeHome()
    const { store } = freshStore()
    s = createServices({ boards: store, model, adapters, run, home: paths.home, jobs: new Jobs() })
    // The server checks the Host header against its port, so learn a free port first.
    const probe = createHttpServer({ services: s, port: 0, token: 't' })
    await new Promise<void>(done => probe.server.listen(0, '127.0.0.1', done))
    const port = (probe.server.address() as AddressInfo).port
    probe.server.close()
    const http = createHttpServer({ services: s, port, token: 't' })
    await new Promise<void>(done => http.server.listen(port, '127.0.0.1', done))
    base = `http://127.0.0.1:${port}`
    close = () => http.server.close()
  })
  after(() => close())

  test('GET /api/repos lists the clones found under the home folder', async () => {
    const { repos } = await json('/api/repos?refresh=1')
    assert.deepEqual(repos.map((r: { path: string; github: string }) => [r.path, r.github]), [[paths.app, 'acme/app']])
  })

  test('a PR link resolves to its local clone and the PR title', async () => {
    const r = await post('/api/quick/resolve', { text: 'https://github.com/acme/app/pull/298' })
    assert.equal(r.ok, true, r.error)
    assert.deepEqual(r.scope, { repo: paths.app, prs: [298] })
    assert.equal(r.name, 'Title of #298')
    assert.equal(r.repo.path, paths.app)
  })

  test('a PR of a repo with no clone asks for the folder; a folder that is not a repo says so', async () => {
    const r = await post('/api/quick/resolve', { text: 'acme/web#1' })
    assert.equal(r.ok, false)
    assert.equal(r.needsRepo, 'acme/web')
    const notRepo = await post('/api/quick/resolve', { text: '#1', repo: paths.home })
    assert.equal(notRepo.ok, false)
    assert.match(notRepo.error, /not a git repository/)
    assert.equal((await api('/api/quick/resolve', { method: 'POST', body: JSON.stringify({ text: '#1', repo: 'relative/path' }) })).status, 400)
  })

  test('Collect and explain: one job collects, explains with one model call, and the board is ready', async () => {
    const before = modelCalls
    const { change, job } = await post('/api/changes/quick', { name: 'Global quests', scope: { repo: paths.app, prs: [298] } })
    assert.equal(job.kind, 'explain')
    const [done] = await waitFor(change.id)
    assert.equal(done.state, 'done', done.error)
    assert.match(done.detail, /^Board ready: \d+ cited cards/)
    assert.equal(modelCalls - before, 1, 'one model call')
    const saved = new EvidenceStore(s.db).change(change.id)
    assert.ok(saved.board, 'the change has its board')
    assert.ok(saved.collectedAt)
    assert.ok(s.boards.getBoard(saved.board!).items.some(i => i.kind === 'card'))
    const { repos } = await json('/api/repos')
    assert.equal(repos[0].usedAt, saved.updatedAt, 'the repo now counts as used')
  })

  test('nothing collected stops before the model, with a reason', async () => {
    const before = modelCalls
    const { change } = await post('/api/changes/quick', { name: 'Missing', scope: { repo: paths.app, prs: [404] } })
    const [done] = await waitFor(change.id)
    assert.equal(done.state, 'failed')
    assert.match(done.error, /Nothing collected.*PR #404 not found/)
    assert.equal(modelCalls, before)
    assert.equal(new EvidenceStore(s.db).change(change.id).board, null)
  })

  test('Just collect: no model call, no board', async () => {
    const before = modelCalls
    const { change, job } = await post('/api/changes/quick', { name: 'Only collect', scope: { repo: paths.app, prs: [7] }, explain: false })
    assert.equal(job.kind, 'collect')
    const [done] = await waitFor(change.id)
    assert.equal(done.state, 'done', done.error)
    assert.equal(modelCalls, before)
    const saved = new EvidenceStore(s.db).change(change.id)
    assert.ok(saved.collectedAt)
    assert.equal(saved.board, null)
  })

  test('an empty scope is refused before anything starts', async () => {
    const res = await api('/api/changes/quick', { method: 'POST', body: JSON.stringify({ name: 'x', scope: {} }) })
    assert.equal(res.status, 400)
  })
})
