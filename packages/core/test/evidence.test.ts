import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { collectChange, joinSources, type Adapters } from '../src/evidence/collect.ts'
import { planBoardAdapter } from '../src/evidence/plan-board.ts'
import { cite } from '../src/evidence/provenance.ts'
import { cleanScope, EvidenceStore } from '../src/evidence/store.ts'
import type { Collected, EvidenceRecord } from '../src/evidence/types.ts'
import { freshStore, note } from './helpers.ts'

const record = (id: string, extra: Partial<EvidenceRecord> = {}): EvidenceRecord => ({
  id,
  source: 'git',
  kind: 'commit',
  at: 1_000,
  ref: { kind: 'commit', repo: '/r', sha: 'a'.repeat(40) },
  title: id,
  text: '',
  meta: {},
  ...extra
})

const fixed = <S extends Collected['records'][number]['source']>(source: S, collected: Partial<Collected> = {}) => ({ source, collect: async () => ({ records: [], links: [], warnings: [], ...collected }) })

function setup() {
  const { store } = freshStore()
  const evidence = new EvidenceStore(store.db)
  return { boards: store, evidence }
}

describe('evidence store', () => {
  test('a change needs a scope, and keeps only what it understands', () => {
    const { evidence } = setup()
    assert.throws(() => evidence.createChange('x', {}), /scope|covers/)
    const scope = cleanScope({ repo: ' /r ', prs: ['3', 3, -1, 'x'], since: 'not a date', until: '2026-11-30', bogus: 1, commits: { range: '' } })
    assert.deepEqual(scope, { repo: '/r', prs: [3], until: '2026-11-30' })
  })

  test('strips secrets from every record before it is stored, including meta and refs', async () => {
    const { evidence } = setup()
    const change = evidence.createChange('Leaky', { since: '2026-11-01' })
    const token = 'gh' + 'p_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'
    const result = evidence.saveCollected(change.id, [
      { records: [record('r1', { title: `deploy with ${token}`, text: `GITHUB_TOKEN=${token}`, meta: { command: `curl -H "Authorization: Bearer ${token}"` } })], links: [], warnings: [] }
    ])
    assert.ok(result.redactions >= 3)
    const [stored] = evidence.records(['r1'])
    assert.ok(!JSON.stringify(stored).includes(token))
    assert.ok(stored!.redactions >= 3)
  })

  test('transcripts are stored already redacted', () => {
    const { evidence } = setup()
    const key = 'sk-' + 'ant-api03-' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6'
    const saved = evidence.addTranscript('chat', `User: my key is ${key}\nClaude: please rotate it`)
    assert.equal(saved.redactions, 1)
    assert.ok(!evidence.transcripts([saved.id])[0]!.text.includes(key))
  })

  test('recollecting replaces what a change covers but keeps shared records and known links', () => {
    const { evidence } = setup()
    const a = evidence.createChange('A', { since: '2026-11-01' })
    const b = evidence.createChange('B', { since: '2026-11-01' })
    evidence.saveCollected(a.id, [{ records: [record('r1'), record('r2')], links: [{ from: 'r1', to: 'r2', why: 'contains' }, { from: 'r1', to: 'ghost', why: 'contains' }], warnings: ['w'] }])
    evidence.saveCollected(b.id, [{ records: [record('r2')], links: [], warnings: [] }])
    evidence.saveCollected(a.id, [{ records: [record('r1')], links: [], warnings: [] }])
    assert.equal(evidence.timeline(a.id).total, 1)
    assert.equal(evidence.timeline(b.id).total, 1)
    assert.deepEqual(evidence.linksOf(['r1']), [{ from: 'r1', to: 'r2', why: 'contains' }], 'the dangling link was never stored')
    assert.deepEqual(evidence.change(a.id).warnings, [])
  })

  test('timeline orders by time and filters by source, kind and text', () => {
    const { evidence } = setup()
    const c = evidence.createChange('T', { since: '2026-11-01' })
    evidence.saveCollected(c.id, [
      {
        records: [
          record('late', { at: 3_000, title: 'tag the release' }),
          record('early', { at: 1_000, source: 'claude-code', kind: 'session_message', ref: { kind: 'session', source: 'claude-code', sessionId: 's', at: '2026-11-30T10:00:00Z' }, title: 'why 100%_done?' }),
          record('mid', { at: 2_000, source: 'github', kind: 'pr', ref: { kind: 'github', url: 'https://github.com/o/r/pull/1', repo: 'o/r', number: 1 } })
        ],
        links: [],
        warnings: []
      }
    ])
    assert.deepEqual(evidence.timeline(c.id).records.map(r => r.id), ['early', 'mid', 'late'])
    assert.deepEqual(evidence.timeline(c.id, { sources: ['github'] }).records.map(r => r.id), ['mid'])
    assert.deepEqual(evidence.timeline(c.id, { kinds: ['commit'] }).records.map(r => r.id), ['late'])
    assert.deepEqual(evidence.timeline(c.id, { query: '100%_' }).records.map(r => r.id), ['early'], 'like wildcards are escaped')
    assert.deepEqual(evidence.timeline(c.id, { limit: 1, offset: 1 }).records.map(r => r.id), ['mid'])
  })
})

describe('collection pipeline', () => {
  const adapters = (overrides: Partial<Adapters> = {}): Adapters => ({
    git: fixed('git'),
    github: fixed('github'),
    claudeCode: fixed('claude-code'),
    transcript: fixed('transcript'),
    ...overrides
  })

  test('calls only the adapters the scope needs, passes git SHAs to GitHub, and survives a failing one', async () => {
    const { boards, evidence } = setup()
    const calls: string[] = []
    let githubShas: string[] | undefined
    const change = evidence.createChange('Work', { repo: '/r', commits: { range: 'a..b' } })
    await collectChange(boards, evidence, change.id, adapters({
      git: { source: 'git', collect: async () => (calls.push('git'), { records: [record('git:commit:abc', { meta: { sha: 'abc' } })], links: [], warnings: [] }) },
      github: { source: 'github', collect: async input => (calls.push('github'), (githubShas = input.shas), { records: [], links: [], warnings: [] }) },
      claudeCode: { source: 'claude-code', collect: async () => { calls.push('claude-code'); throw new Error('boom') } }
    }))
    assert.deepEqual(calls, ['git', 'github'], 'no sessions in scope, so no session adapter')
    assert.deepEqual(githubShas, ['abc'])

    const withSessions = evidence.createChange('S', { sessions: ['s1'] })
    const result = await collectChange(boards, evidence, withSessions.id, adapters({ claudeCode: { source: 'claude-code', collect: async () => { throw new Error('boom') } } }))
    assert.deepEqual(result.warnings, ['claude-code failed: boom'])
  })

  test('feeds stored transcripts and a plan board, and warns about missing ones', async () => {
    const { boards, evidence } = setup()
    const board = boards.createBoard({ name: 'Plan' }, [{ id: 'g', kind: 'group', title: 'Ship', x: 0, y: 0, w: 400, h: 300 }, { id: 'n', ...note('write tests', 20, 60, { group: 'g' }) }])
    const t = evidence.addTranscript('chat', 'User: hi')
    let fed: string[] = []
    const change = evidence.createChange('With plan', { transcripts: [t.id, 't_missing'], planBoard: board.id })
    const result = await collectChange(boards, evidence, change.id, adapters({
      transcript: { source: 'transcript', collect: async input => ((fed = input.map(i => i.text)), { records: [], links: [], warnings: [] }) }
    }))
    assert.deepEqual(fed, ['User: hi'])
    assert.ok(result.warnings.some(w => w.includes('t_missing')))
    const plan = evidence.timeline(change.id, { sources: ['plan-board'] }).records
    assert.deepEqual(plan.map(r => r.title), ['Ship', 'write tests'])
    assert.equal(plan[1]!.meta.section, 'Ship')
  })

  test('joins sessions to the commits they made and the files they edited', () => {
    const sha = '1234567890abcdef1234567890abcdef12345678'
    const records = [
      record(`git:commit:${sha}`, { at: 5_000, meta: { sha } }),
      record(`git:file:${sha}:server/src/quests.rs`, { kind: 'file_change', at: 5_000, meta: { sha, path: 'server/src/quests.rs' } }),
      record('cc:s:u1:0', { source: 'claude-code', kind: 'session_tool', at: 1_000, meta: { tool: 'Edit', file: 'server/src/quests.rs' } }),
      record('cc:s:u2:0', { source: 'claude-code', kind: 'session_tool', at: 4_000, meta: { tool: 'Bash', commits: ['1234567'] } }),
      record('cc:s:u3:0', { source: 'claude-code', kind: 'session_tool', at: 9_000, meta: { tool: 'Edit', file: 'server/src/quests.rs' } })
    ]
    assert.deepEqual(joinSources(records), [
      { from: 'cc:s:u2:0', to: `git:commit:${sha}`, why: 'made' },
      { from: 'cc:s:u1:0', to: `git:file:${sha}:server/src/quests.rs`, why: 'touches' }
    ])
  })
})

describe('plan board adapter', () => {
  test('turns sections, notes, actions and their results into plan items', async () => {
    const { boards } = setup()
    const board = boards.createBoard({ name: 'Plan' }, [
      { id: 'g', kind: 'group', title: 'Build', x: 0, y: 0, w: 500, h: 300 },
      { id: 'a', kind: 'action', text: 'Add wars table', owner: 'Eze', due: 'Fri', group: 'g', x: 20, y: 60, w: 200, h: 120 },
      { id: 'c', kind: 'card', title: 'Schema', body: 'wars(id)', for: 'a', by: 'claude', x: 300, y: 60, w: 320, h: 220 }
    ])
    const { records, links } = await planBoardAdapter.collect({ store: boards, board: 'plan' })
    const action = records.find(r => r.ref.kind === 'plan' && r.ref.item === 'a')!
    assert.equal(action.meta.owner, 'Eze')
    assert.match(action.text, /Result: Schema\nwars\(id\)/)
    assert.ok(!records.some(r => r.ref.kind === 'plan' && r.ref.item === 'c'), 'a result is folded into its note')
    assert.deepEqual(links, [{ from: `plan:${board.id}:g`, to: `plan:${board.id}:a`, why: 'contains' }])
  })
})

describe('citations', () => {
  const sha = 'abcdef1234567890abcdef1234567890abcdef12'
  test('a commit with a file and lines links to the blob at that commit', () => {
    assert.deepEqual(cite({ kind: 'commit', repo: '/r', sha, path: 'server/src/a b.rs', line: 10, lineEnd: 20 }, 'o/r'), {
      label: 'abcdef1 server/src/a b.rs:10-20',
      href: `https://github.com/o/r/blob/${sha}/server/src/a%20b.rs#L10-L20`
    })
  })
  test('without a GitHub remote, a commit says how to open it locally', () => {
    assert.equal(cite({ kind: 'commit', repo: '/r', sha }).open, 'git -C /r show abcdef1')
  })
  test('a review comment, a session and a transcript read as themselves', () => {
    assert.equal(cite({ kind: 'github', url: 'https://github.com/o/r/pull/7#discussion_r1', repo: 'o/r', number: 7, path: 'x.rs', line: 3 }).label, '#7 comment x.rs:3')
    const session = cite({ kind: 'session', source: 'claude-code', sessionId: '13a68e79-f3b0', at: '2026-11-30T14:02:00Z' })
    assert.equal(session.label, 'session 13a68e79 · 2026-11-30 14:02')
    assert.equal(session.open, 'claude --resume 13a68e79-f3b0')
    assert.equal(cite({ kind: 'session', source: 'transcript', sessionId: 't_abc', at: '', index: 4 }).label, 'transcript t_abc #5')
  })
})

describe('collection pipeline: PR-only scopes', () => {
  test('reads the commits a PR lists from git, so the diffs are there', async () => {
    const { boards, evidence } = setup()
    const sha = 'b'.repeat(40)
    const asked: string[][] = []
    const change = evidence.createChange('PR only', { repo: '/r', prs: [7] })
    await collectChange(boards, evidence, change.id, {
      git: { source: 'git', collect: async input => (asked.push(input.scope.commits?.shas ?? []), { records: [record(`git:commit:${sha}`, { meta: { sha } })], links: [], warnings: [] }) },
      github: { source: 'github', collect: async () => ({ records: [record('gh:pr:o/r#7', { source: 'github', kind: 'pr', meta: { commits: [sha, 'not-a-sha'] } })], links: [{ from: 'gh:pr:o/r#7', to: `git:commit:${sha}`, why: 'contains' }], warnings: [] }) },
      claudeCode: { source: 'claude-code', collect: async () => ({ records: [], links: [], warnings: [] }) },
      transcript: { source: 'transcript', collect: async () => ({ records: [], links: [], warnings: [] }) }
    })
    assert.deepEqual(asked, [[sha]], 'git was asked only for the PR commits')
    assert.deepEqual(evidence.linksOf([`git:commit:${sha}`]), [{ from: 'gh:pr:o/r#7', to: `git:commit:${sha}`, why: 'contains' }])
  })
})
