import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { workspaceFor, type Deps } from '../src/agents/ops.ts'
import { pickFiles, snapshotAt, SNAPSHOT_LIMITS } from '../src/agents/snapshot.ts'
import { EvidenceStore } from '../src/evidence/store.ts'
import { freshStore } from './helpers.ts'

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } }).toString().trim()

/** A repo whose checkout is left at the first commit while the change ends at the second. */
function repoBehind() {
  const repo = mkdtempSync(join(tmpdir(), 'cdb-snap-'))
  git(repo, 'init', '-q', '-b', 'main')
  mkdirSync(join(repo, 'server/src'), { recursive: true })
  mkdirSync(join(repo, 'client/assets'), { recursive: true })
  mkdirSync(join(repo, 'legacy'), { recursive: true })
  writeFileSync(join(repo, 'server/src/quests.rs'), 'fn old() {}\n')
  writeFileSync(join(repo, 'README.md'), '# repo\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'first')
  const first = git(repo, 'rev-parse', 'HEAD')
  writeFileSync(join(repo, 'server/src/quests.rs'), 'fn global_quest_date() {}\n')
  writeFileSync(join(repo, 'client/assets/hero.png'), Buffer.alloc(2048, 1))
  writeFileSync(join(repo, 'client/big.json'), 'x'.repeat(SNAPSHOT_LIMITS.fileBytes + 1))
  writeFileSync(join(repo, 'client/ui.gd'), 'extends Node\n')
  writeFileSync(join(repo, 'legacy/Mod.bas'), "' untouched\n")
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'second')
  const second = git(repo, 'rev-parse', 'HEAD')
  git(repo, 'checkout', '-q', first)
  return { repo, first, second }
}

describe('snapshots of the code at the end of a change', () => {
  test('hold the change\'s code, not the checkout, and leave out assets, big files and untouched folders', async () => {
    const { repo, second } = repoBehind()
    const home = mkdtempSync(join(tmpdir(), 'cdb-home-'))
    const snap = (await snapshotAt(repo, second, ['server', 'client'], home))!
    assert.equal(readFileSync(join(snap.path, 'server/src/quests.rs'), 'utf8'), 'fn global_quest_date() {}\n')
    assert.ok(existsSync(join(snap.path, 'client/ui.gd')))
    assert.ok(existsSync(join(snap.path, 'README.md')), 'top-level files come along')
    assert.ok(!existsSync(join(snap.path, 'client/assets/hero.png')), 'assets are left out')
    assert.ok(!existsSync(join(snap.path, 'client/big.json')), 'oversized files are left out')
    assert.ok(!existsSync(join(snap.path, 'legacy')), 'untouched folders are left out')
    assert.equal(snap.skipped, 2)
    assert.equal(readFileSync(join(repo, 'server/src/quests.rs'), 'utf8'), 'fn old() {}\n', 'the checkout is untouched')
    assert.equal(git(repo, 'status', '--porcelain'), '')
  })

  test('is reused for the same commit and folders, and refuses bad input', async () => {
    const { repo, second } = repoBehind()
    const home = mkdtempSync(join(tmpdir(), 'cdb-home-'))
    const a = (await snapshotAt(repo, second, ['server'], home))!
    writeFileSync(join(a.path, 'server/src/marker'), 'kept')
    const b = (await snapshotAt(repo, second, ['server'], home))!
    assert.equal(a.path, b.path)
    assert.ok(existsSync(join(b.path, 'server/src/marker')), 'not rebuilt')
    assert.equal(await snapshotAt(repo, '--output=/tmp/x', ['server'], home), null)
    assert.equal(await snapshotAt(repo, 'f'.repeat(40), ['server'], home), null)
  })

  test('picks only safe, small, wanted files from ls-tree output', () => {
    const tree = [
      '100644 blob ' + 'a'.repeat(40) + '     12\tserver/a.rs',
      '100644 blob ' + 'b'.repeat(40) + '     12\tlegacy/b.bas',
      '100644 blob ' + 'c'.repeat(40) + '     12\tclient/c.ogg',
      '160000 commit ' + 'd'.repeat(40) + '       -\tvendor/sub',
      '100644 blob ' + 'e'.repeat(40) + '     12\tCLAUDE.md'
    ].join('\n')
    assert.deepEqual(pickFiles(tree, ['server', 'client']).picked.map(e => e.path), ['server/a.rs', 'CLAUDE.md'])
  })

  test('agents on a board that explains a change read the snapshot at its last commit', async () => {
    const { repo, second } = repoBehind()
    const { store } = freshStore()
    const evidence = new EvidenceStore(store.db)
    const board = store.createBoard({ name: 'What happened' })
    const change = evidence.createChange('C', { repo, since: '2026-01-01' })
    evidence.updateChange(change.id, { board: board.id })
    evidence.saveCollected(change.id, [
      {
        records: [
          { id: `git:commit:${second}`, source: 'git', kind: 'commit', at: 2, ref: { kind: 'commit', repo, sha: second }, title: 'second', text: '', meta: { sha: second } },
          { id: `git:file:${second}:server/src/quests.rs`, source: 'git', kind: 'file_change', at: 2, ref: { kind: 'commit', repo, sha: second, path: 'server/src/quests.rs' }, title: 'M server/src/quests.rs', text: '', meta: { sha: second, path: 'server/src/quests.rs' } }
        ],
        links: [],
        warnings: []
      }
    ])
    const home = mkdtempSync(join(tmpdir(), 'cdb-home-'))
    const deps = { boards: store, evidence, home } as unknown as Deps
    const ws = await workspaceFor(deps, board.id)
    assert.ok(ws.cwd && ws.cwd.startsWith(home))
    assert.match(ws.note, new RegExp(`commit ${second.slice(0, 7)}`))
    assert.equal(readFileSync(join(ws.cwd!, 'server/src/quests.rs'), 'utf8'), 'fn global_quest_date() {}\n')
    const plain = store.createBoard({ name: 'Plan' })
    assert.deepEqual(await workspaceFor(deps, plain.id), { note: 'You can search and read the web.' })
  })
})
