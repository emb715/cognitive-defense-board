import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { describe, test } from 'node:test'
import { workspaceFor, type Deps } from '../src/agents/ops.ts'
import { pickFiles, pruneSnapshots, snapshotAt, SNAPSHOT_LIMITS } from '../src/agents/snapshot.ts'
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

/** A finished snapshot folder under `home`, its marker `daysOld` days old. */
function fakeSnapshot(home: string, name: string, daysOld: number): string {
  const path = join(home, 'snapshots', name)
  mkdirSync(join(path, 'src'), { recursive: true })
  writeFileSync(join(path, 'src/a.ts'), 'x')
  const marker = join(path, '.cdb-snapshot.json')
  writeFileSync(marker, '{}')
  const at = new Date(Date.now() - daysOld * 24 * 60 * 60 * 1000)
  utimesSync(marker, at, at)
  return path
}

const left = (home: string) => readdirSync(join(home, 'snapshots')).sort()

describe('pruning old snapshots', () => {
  test('removes snapshots older than maxAgeDays, by the marker\'s age', () => {
    const home = mkdtempSync(join(tmpdir(), 'cdb-home-'))
    fakeSnapshot(home, 'new', 1)
    fakeSnapshot(home, 'old', 40)
    fakeSnapshot(home, 'older', 10)
    const removed = pruneSnapshots(home, { maxAgeDays: 7 })
    assert.deepEqual(left(home), ['new'])
    assert.equal(removed.length, 2)
    fakeSnapshot(home, 'month', 31)
    pruneSnapshots(home)
    assert.deepEqual(left(home), ['new'], 'the default keeps 30 days')
  })

  test('keeps only the newest maxCount, and never keepPaths', () => {
    const home = mkdtempSync(join(tmpdir(), 'cdb-home-'))
    for (let i = 0; i < 5; i += 1) fakeSnapshot(home, `s${i}`, i)
    const pinned = fakeSnapshot(home, 'pinned', 60)
    pruneSnapshots(home, { maxCount: 2, keepPaths: [pinned] })
    assert.deepEqual(left(home), ['pinned', 's0', 's1'])
  })

  test('leaves folders still being built (no marker) alone', () => {
    const home = mkdtempSync(join(tmpdir(), 'cdb-home-'))
    mkdirSync(join(home, 'snapshots', 'building'), { recursive: true })
    fakeSnapshot(home, 'old', 90)
    pruneSnapshots(home)
    assert.deepEqual(left(home), ['building'])
  })

  test('never follows or removes symlinks', () => {
    const home = mkdtempSync(join(tmpdir(), 'cdb-home-'))
    const outside = mkdtempSync(join(tmpdir(), 'cdb-outside-'))
    const target = fakeSnapshot(outside, 'victim', 90)
    mkdirSync(join(home, 'snapshots'))
    symlinkSync(target, join(home, 'snapshots', 'link'))
    const inner = fakeSnapshot(home, 'withlink', 90)
    symlinkSync(join(outside, 'snapshots'), join(inner, 'src', 'escape'))
    pruneSnapshots(home, { maxCount: 0 })
    assert.deepEqual(left(home), ['link'], 'the symlink is skipped, the real folder goes')
    assert.ok(existsSync(join(target, 'src/a.ts')), 'the link target is untouched')
    assert.ok(existsSync(join(target, '.cdb-snapshot.json')), 'a symlink inside a removed snapshot is not followed')
  })

  test('refuses a snapshots folder that leads outside home', () => {
    const home = mkdtempSync(join(tmpdir(), 'cdb-home-'))
    const outside = mkdtempSync(join(tmpdir(), 'cdb-outside-'))
    fakeSnapshot(outside, 'victim', 90)
    symlinkSync(join(outside, 'snapshots'), join(home, 'snapshots'))
    assert.deepEqual(pruneSnapshots(home, { maxCount: 0 }), [])
    assert.deepEqual(readdirSync(join(outside, 'snapshots')), ['victim'])
    assert.deepEqual(pruneSnapshots(mkdtempSync(join(tmpdir(), 'cdb-empty-'))), [], 'no snapshots folder is fine')
  })

  test('runs after a build and keeps the snapshot just built', async () => {
    const { repo, second } = repoBehind()
    const home = mkdtempSync(join(tmpdir(), 'cdb-home-'))
    fakeSnapshot(home, 'stale', 45)
    const snap = (await snapshotAt(repo, second, ['server'], home))!
    assert.ok(existsSync(join(snap.path, 'server/src/quests.rs')))
    assert.deepEqual(left(home), [basename(snap.path)])
  })
})
