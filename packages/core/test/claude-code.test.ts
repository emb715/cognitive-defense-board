import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { claudeCodeAdapter, listSessions, slugOf } from '../src/evidence/claude-code.ts'
import type { EvidenceRecord } from '../src/evidence/types.ts'
import { EVIDENCE_LIMITS } from '../src/evidence/types.ts'

const REPO = '/work/acme/app'
const SLUG = slugOf(REPO)
const MAIN = 'aaaaaaaa-0000-4000-8000-000000000001'
const WORKTREE = 'bbbbbbbb-0000-4000-8000-000000000002'
const OTHER = 'cccccccc-0000-4000-8000-000000000003'

let n = 0
const ts = (minute: number) => new Date(Date.UTC(2026, 10, 20, 10, minute)).toISOString()
const base = (sessionId: string, minute: number, cwd = REPO) => ({ uuid: `u-${++n}`, parentUuid: null, timestamp: ts(minute), sessionId, cwd, gitBranch: 'feature/x', isSidechain: false })
const user = (sessionId: string, minute: number, content: unknown, extra: object = {}) => ({ type: 'user', ...base(sessionId, minute), message: { role: 'user', content }, ...extra })
const assistant = (sessionId: string, minute: number, content: unknown[], extra: object = {}) => ({ type: 'assistant', ...base(sessionId, minute), message: { role: 'assistant', content }, ...extra })
const jsonl = (lines: unknown[]) => lines.map(l => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n'

/** A projects folder with the real layout: repo, a worktree, a subagent and an unrelated project. */
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'cdb-cc-'))
  const repoDir = join(dir, SLUG)
  const wtDir = join(dir, `${SLUG}--claude-worktrees-quick-fox`)
  const otherDir = join(dir, slugOf('/work/elsewhere'))
  for (const d of [repoDir, wtDir, otherDir]) mkdirSync(d, { recursive: true })

  writeFileSync(
    join(repoDir, `${MAIN}.jsonl`),
    jsonl([
      { type: 'queue-operation', operation: 'enqueue', sessionId: MAIN, timestamp: ts(0) },
      { type: 'file-history-snapshot', snapshot: {} },
      { type: 'api-request', sessionId: MAIN, body: { type: 'user' } },
      { type: 'attachment', ...base(MAIN, 0), attachment: { type: 'x' } },
      user(MAIN, 0, '<system-reminder>harness note</system-reminder>Please add the quest log', {}),
      user(MAIN, 1, 'Caveat: meta line', { isMeta: true }),
      '{"type":"user", this is not json',
      assistant(MAIN, 2, [
        { type: 'thinking', thinking: 'Considering the quest module' },
        { type: 'text', text: 'I will edit the quest module.' },
        { type: 'tool_use', id: 'tu-edit', name: 'Edit', input: { file_path: `${REPO}/server/src/quests.rs`, old_string: 'a'.repeat(5000), new_string: 'b'.repeat(5000) } }
      ]),
      user(MAIN, 3, [{ type: 'tool_result', tool_use_id: 'tu-edit', content: 'The file was updated' }]),
      assistant(MAIN, 4, [{ type: 'tool_use', id: 'tu-read', name: 'Read', input: { file_path: '/etc/hosts' } }]),
      user(MAIN, 5, [{ type: 'tool_result', tool_use_id: 'tu-read', content: [{ type: 'text', text: 'File does not exist' }], is_error: true }]),
      assistant(MAIN, 6, [{ type: 'tool_use', id: 'tu-grep', name: 'Grep', input: { pattern: 'fn quest', path: `${REPO}/server` } }]),
      assistant(MAIN, 7, [{ type: 'tool_use', id: 'tu-commit', name: 'Bash', input: { command: 'git add -A && git commit -m "Add quest log"', description: 'Commit' } }]),
      user(MAIN, 8, [{ type: 'tool_result', tool_use_id: 'tu-commit', content: '[feature/x 1a2b3c4] Add quest log\n 1 file changed, 3 insertions(+)' }]),
      user(MAIN, 9, [{ type: 'text', text: '<command-name>/review</command-name>\n<command-message>review</command-message>\n<command-args>the quest log</command-args>' }]),
      { type: 'custom-title', customTitle: 'Quest log work', sessionId: MAIN },
      { type: 'cost-state', sessionId: MAIN },
      { type: 'last-prompt', sessionId: MAIN }
    ])
  )
  const subDir = join(repoDir, MAIN, 'subagents')
  mkdirSync(subDir, { recursive: true })
  writeFileSync(join(subDir, 'agent-a1.meta.json'), JSON.stringify({ agentType: 'Explore', description: 'Find quest code' }))
  writeFileSync(
    join(subDir, 'agent-a1.jsonl'),
    jsonl([
      user(MAIN, 3, 'Find where quests are stored', { isSidechain: true, agentId: 'a1' }),
      assistant(MAIN, 4, [{ type: 'text', text: 'They are in server/src/quests.rs' }], { isSidechain: true, agentId: 'a1' })
    ])
  )

  writeFileSync(
    join(wtDir, `${WORKTREE}.jsonl`),
    jsonl([user(WORKTREE, 30, 'Fix the flaky test in the worktree', {}), assistant(WORKTREE, 31, [{ type: 'text', text: 'Done.' }])])
  )
  writeFileSync(join(otherDir, `${OTHER}.jsonl`), jsonl([user(OTHER, 10, 'Unrelated project work', { cwd: '/work/elsewhere' })]))
  return dir
}

const byTitle = (records: EvidenceRecord[], prefix: string) => records.find(r => r.title.startsWith(prefix))

describe('claude code sessions: listing', () => {
  test('finds the repo and its worktrees, not other projects, newest first', async () => {
    const dir = fixture()
    const sessions = await listSessions({ projectsDir: dir, repo: REPO })
    assert.deepEqual(sessions.map(s => s.sessionId), [WORKTREE, MAIN])
    const main = sessions[1]!
    assert.equal(main.title, 'Quest log work', 'custom title wins')
    assert.equal(sessions[0]!.title, 'Fix the flaky test in the worktree', 'else the first prompt')
    assert.equal(main.startedAt, Date.parse(ts(0)))
    assert.equal(main.endedAt, Date.parse(ts(9)))
    assert.equal(main.subagents, 1)
    assert.equal(main.cwd, REPO)
    assert.equal(main.gitBranch, 'feature/x')
    // Prompts at 0 and 9, four assistant lines; meta and tool-result-only lines don't count.
    assert.equal(main.messages, 6)
  })

  test('filters by a time window', async () => {
    const dir = fixture()
    const late = await listSessions({ projectsDir: dir, repo: REPO, since: ts(20) })
    assert.deepEqual(late.map(s => s.sessionId), [WORKTREE])
    const early = await listSessions({ projectsDir: dir, repo: REPO, until: ts(5) })
    assert.deepEqual(early.map(s => s.sessionId), [MAIN])
    const all = await listSessions({ projectsDir: dir })
    assert.equal(all.length, 3)
  })

  test('a missing projects folder lists nothing', async () => {
    assert.deepEqual(await listSessions({ projectsDir: join(tmpdir(), 'cdb-nope-' + Date.now()), repo: REPO }), [])
  })
})

describe('claude code sessions: records', () => {
  test('keeps real prompts and assistant text, skips noise', async () => {
    const dir = fixture()
    const { records, warnings } = await claudeCodeAdapter.collect({ projectsDir: dir, sessions: [MAIN] })
    assert.deepEqual(warnings, [])
    const users = records.filter(r => r.kind === 'session_message' && r.meta.role === 'user' && !r.meta.subagent)
    assert.deepEqual(users.map(r => r.text), ['Please add the quest log', '/review\n\nthe quest log'])
    assert.ok(!records.some(r => r.text.includes('harness note')), 'system reminders are stripped')
    assert.ok(!records.some(r => r.text.includes('Caveat')), 'meta lines skipped')
    const said = byTitle(records, 'I will edit')!
    assert.equal(said.meta.role, 'assistant')
    assert.equal(said.meta.branch, 'feature/x')
    assert.equal(said.meta.cwd, REPO)
    assert.match(said.id, new RegExp(`^cc:${MAIN}:u-\\d+:1$`))
    assert.equal(said.ref.kind === 'session' && said.ref.sessionId, MAIN)
    assert.equal(said.ref.kind === 'session' && said.ref.at, ts(2))
    assert.equal(said.at, Date.parse(ts(2)))
  })

  test('tool uses get titles, relative files, compact inputs and their results', async () => {
    const dir = fixture()
    const { records } = await claudeCodeAdapter.collect({ projectsDir: dir, sessions: [MAIN] })
    const tools = records.filter(r => r.kind === 'session_tool')
    assert.deepEqual(tools.map(t => t.title), ['Edit server/src/quests.rs', 'Read /etc/hosts', 'Grep "fn quest" in server', 'Bash: git add -A && git commit -m "Add quest log"'])

    const edit = tools[0]!
    assert.equal(edit.meta.tool, 'Edit')
    assert.equal(edit.meta.file, 'server/src/quests.rs')
    assert.ok(edit.text.length < 800, 'the edit body is not stored whole')
    assert.ok(!edit.text.includes('a'.repeat(400)))
    assert.equal(edit.meta.result, 'ok')
    assert.equal(edit.meta.resultExcerpt, 'The file was updated')

    const read = tools[1]!
    assert.equal(read.meta.file, '/etc/hosts', 'outside cwd stays absolute')
    assert.equal(read.meta.result, 'error')
    assert.equal(read.meta.resultExcerpt, 'File does not exist')

    assert.equal(tools[2]!.meta.result, undefined, 'no result seen')
    const commit = tools[3]!
    assert.equal(commit.meta.command, 'git add -A && git commit -m "Add quest log"')
    assert.deepEqual(commit.meta.commits, ['1a2b3c4'])
  })

  test('thinking only on request', async () => {
    const dir = fixture()
    const without = await claudeCodeAdapter.collect({ projectsDir: dir, sessions: [MAIN] })
    assert.ok(!without.records.some(r => r.meta.thinking))
    const withThinking = await claudeCodeAdapter.collect({ projectsDir: dir, sessions: [MAIN], includeThinking: true })
    const thought = withThinking.records.find(r => r.meta.thinking)!
    assert.equal(thought.text, 'Considering the quest module')
    assert.equal(thought.meta.role, 'assistant')
  })

  test('subagent lines are tagged and belong to the parent session', async () => {
    const dir = fixture()
    const { records } = await claudeCodeAdapter.collect({ projectsDir: dir, sessions: [MAIN] })
    const sub = records.filter(r => r.meta.subagent)
    assert.equal(sub.length, 2)
    for (const r of sub) {
      assert.equal(r.meta.subagent, 'Find quest code')
      assert.equal(r.ref.kind === 'session' && r.ref.sessionId, MAIN)
      assert.ok(r.ref.kind === 'session' && r.ref.file?.includes('subagents'))
    }
    const off = await claudeCodeAdapter.collect({ projectsDir: dir, sessions: [MAIN], includeSubagents: false })
    assert.ok(!off.records.some(r => r.meta.subagent))
  })

  test('repo and window select sessions; unknown ids warn; ids are stable', async () => {
    const dir = fixture()
    const first = await claudeCodeAdapter.collect({ projectsDir: dir, repo: REPO, since: '2026-11-20', until: '2026-11-20', sessions: ['dddddddd-missing'] })
    assert.ok(first.records.some(r => r.ref.kind === 'session' && r.ref.sessionId === WORKTREE))
    assert.ok(first.records.some(r => r.ref.kind === 'session' && r.ref.sessionId === MAIN))
    assert.ok(!first.records.some(r => r.ref.kind === 'session' && r.ref.sessionId === OTHER))
    assert.equal(first.warnings.length, 1)
    assert.match(first.warnings[0]!, /dddddddd-missing was not found/)
    const second = await claudeCodeAdapter.collect({ projectsDir: dir, repo: REPO, since: '2026-11-20', until: '2026-11-20' })
    assert.deepEqual(second.records.map(r => r.id), first.records.map(r => r.id))
    assert.equal(new Set(first.records.map(r => r.id)).size, first.records.length)
  })

  test('missing folders warn instead of throwing', async () => {
    const result = await claudeCodeAdapter.collect({ projectsDir: join(tmpdir(), 'cdb-nope-' + Date.now()), sessions: [MAIN] })
    assert.equal(result.records.length, 0)
    assert.equal(result.warnings.length, 1)
  })

  test('caps records per session and streams a large file quickly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cdb-cc-big-'))
    const folder = join(dir, SLUG)
    mkdirSync(folder)
    const id = 'eeeeeeee-0000-4000-8000-000000000005'
    const lines: unknown[] = []
    for (let i = 0; i < 20_000; i++) {
      if (i % 2) lines.push({ type: 'api-request-blob', sessionId: id, blob: 'x'.repeat(200) })
      else lines.push(assistant(id, i % 60, [{ type: 'text', text: `step ${i}` }]))
    }
    writeFileSync(join(folder, `${id}.jsonl`), jsonl(lines))
    const started = performance.now()
    const { records, warnings } = await claudeCodeAdapter.collect({ projectsDir: dir, sessions: [id] })
    const ms = performance.now() - started
    assert.equal(records.length, EVIDENCE_LIMITS.sessionRecords)
    assert.equal(warnings.length, 1)
    assert.match(warnings[0]!, /kept the first 3000/)
    assert.ok(ms < 3000, `took ${ms}ms`)
    const summary = await listSessions({ projectsDir: dir, repo: REPO })
    assert.equal(summary[0]!.messages, 10_000)
  })
})
