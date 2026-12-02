import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, describe, test } from 'node:test'
import { capText, diffOf, fileHistory, gitAdapter, githubRepoOf, githubUrl, newestCommits, parseGithubRemote } from '../src/evidence/git.ts'
import type { CommandRunner, EvidenceRecord } from '../src/evidence/types.ts'

const made: string[] = []
after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true })
})

const DAY = 24 * 60 * 60 * 1000
const START = Date.parse('2026-01-01T12:00:00Z')

/** A real git repository in a temp dir, isolated from the user's git config, with a fake clock. */
function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'git-evidence-'))
  made.push(dir)
  let day = 0
  let who = { name: 'Ana', email: 'ana@example.com' }
  const env = () => {
    const date = new Date(START + day * DAY).toISOString()
    return {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: who.name,
      GIT_AUTHOR_EMAIL: who.email,
      GIT_COMMITTER_NAME: who.name,
      GIT_COMMITTER_EMAIL: who.email,
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_DATE: date
    }
  }
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { env: env(), encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'main')
  const write = (files: Record<string, string | Buffer | null>) => {
    for (const [path, content] of Object.entries(files)) {
      const full = join(dir, path)
      if (content === null) rmSync(full)
      else {
        mkdirSync(dirname(full), { recursive: true })
        writeFileSync(full, content)
      }
    }
  }
  /** Commits the given files one day after the previous commit and returns its full sha. */
  const commit = (message: string, files: Record<string, string | Buffer | null> = {}) => {
    day++
    write(files)
    git('add', '-A')
    git('commit', '-q', '--allow-empty', '-m', message)
    return git('rev-parse', 'HEAD')
  }
  const as = (name: string) => {
    who = { name, email: `${name.toLowerCase()}@example.com` }
  }
  return { dir, git, commit, as, write }
}

const lines = (n: number, tag = 'line') => Array.from({ length: n }, (_, i) => `${tag} ${i + 1}`).join('\n') + '\n'
const ofKind = (records: EvidenceRecord[], kind: string) => records.filter(record => record.kind === kind)
const shasOf = (records: EvidenceRecord[]) => ofKind(records, 'commit').map(record => record.meta.sha)
const byId = (records: EvidenceRecord[], id: string) => {
  const found = records.find(record => record.id === id)
  assert.ok(found, `no record ${id}`)
  return found
}

describe('git adapter: which commits', () => {
  test('a range selects exactly its commits, newest first', async () => {
    const r = repo()
    const c1 = r.commit('one', { 'a.txt': 'a\n' })
    const c2 = r.commit('two', { 'a.txt': 'b\n' })
    const c3 = r.commit('three', { 'a.txt': 'c\n' })
    r.commit('four', { 'a.txt': 'd\n' })
    const got = await gitAdapter.collect({ repo: r.dir, scope: { commits: { range: `${c1}..${c3}` } } })
    assert.deepEqual(got.warnings, [])
    assert.deepEqual(shasOf(got.records), [c3, c2])
    const commit = byId(got.records, `git:commit:${c3}`)
    assert.equal(commit.title, 'three')
    assert.equal(commit.at, START + 3 * DAY)
    assert.deepEqual(commit.ref, { kind: 'commit', repo: r.dir, sha: c3 })
    assert.equal(commit.meta.short, c3.slice(0, 7))
    assert.deepEqual(commit.meta.parents, [c2])
    assert.equal(commit.meta.author, 'Ana')
    assert.equal(commit.meta.email, 'ana@example.com')
    assert.equal(commit.meta.committedAt, new Date(START + 3 * DAY).toISOString())
    assert.equal(commit.meta.merge, false)
    assert.equal(commit.meta.files, 1)
  })

  test('a branch selects its commits not on the base, defaulting to main', async () => {
    const r = repo()
    r.commit('base one', { 'a.txt': 'a\n' })
    r.git('checkout', '-q', '-b', 'feature')
    const f1 = r.commit('feature one', { 'b.txt': 'b\n' })
    const f2 = r.commit('feature two', { 'b.txt': 'bb\n' })
    r.git('checkout', '-q', 'main')
    r.commit('main moves on', { 'a.txt': 'aa\n' })
    const got = await gitAdapter.collect({ repo: r.dir, scope: { branch: { name: 'feature' } } })
    assert.deepEqual(got.warnings, [])
    assert.deepEqual(shasOf(got.records), [f2, f1])
    const explicit = await gitAdapter.collect({ repo: r.dir, scope: { branch: { name: 'feature', base: f1 } } })
    assert.deepEqual(shasOf(explicit.records), [f2])
  })

  test('a branch base prefers origin HEAD over main', async () => {
    const r = repo()
    const c1 = r.commit('one', { 'a.txt': 'a\n' })
    const c2 = r.commit('two', { 'a.txt': 'b\n' })
    r.git('checkout', '-q', '-b', 'feature')
    const f1 = r.commit('feature', { 'b.txt': 'b\n' })
    // origin's default branch is behind main: everything after c1 is the branch's work.
    r.git('update-ref', 'refs/remotes/origin/trunk', c1)
    r.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk')
    const got = await gitAdapter.collect({ repo: r.dir, scope: { branch: { name: 'feature' } }, blame: false })
    assert.deepEqual(shasOf(got.records), [f1, c2])
  })

  test('since and until select commits on HEAD in that window', async () => {
    const r = repo()
    r.commit('day 1', { 'a.txt': '1\n' })
    const d2 = r.commit('day 2', { 'a.txt': '2\n' })
    const d3 = r.commit('day 3', { 'a.txt': '3\n' })
    r.commit('day 4', { 'a.txt': '4\n' })
    const got = await gitAdapter.collect({
      repo: r.dir,
      scope: { since: new Date(START + 2 * DAY - 1000).toISOString(), until: new Date(START + 3 * DAY + 1000).toISOString() }
    })
    assert.deepEqual(got.warnings, [])
    assert.deepEqual(shasOf(got.records), [d3, d2])
  })

  test('listed shas union with a range, deduped by sha', async () => {
    const r = repo()
    const c1 = r.commit('one', { 'a.txt': '1\n' })
    const c2 = r.commit('two', { 'a.txt': '2\n' })
    const c3 = r.commit('three', { 'a.txt': '3\n' })
    const got = await gitAdapter.collect({
      repo: r.dir,
      scope: { commits: { range: `${c1}..${c2}`, shas: [c2.slice(0, 8), c1, 'deadbeefdeadbeef'] } }
    })
    assert.deepEqual(shasOf(got.records), [c2, c1])
    assert.ok(got.warnings.some(w => w.includes('deadbeefdeadbeef')), got.warnings.join('\n'))
    assert.ok(!shasOf(got.records).includes(c3))
  })

  test('paths limit both the commits and their file changes', async () => {
    const r = repo()
    const c0 = r.commit('setup', { 'src/a.ts': 'a\n', 'docs/x.md': 'x\n' })
    const c1 = r.commit('both', { 'src/a.ts': 'aa\n', 'docs/x.md': 'xx\n' })
    r.commit('docs only', { 'docs/x.md': 'xxx\n' })
    const c3 = r.commit('src only', { 'src/a.ts': 'aaa\n' })
    const got = await gitAdapter.collect({ repo: r.dir, scope: { commits: { range: `${c0}..HEAD` }, paths: ['src'] }, blame: false })
    assert.deepEqual(shasOf(got.records), [c3, c1])
    assert.deepEqual(ofKind(got.records, 'file_change').map(record => record.meta.path), ['src/a.ts', 'src/a.ts'])
  })

  test('merge commits are commit records but contribute no file changes', async () => {
    const r = repo()
    const c0 = r.commit('base', { 'a.txt': 'a\n' })
    r.git('checkout', '-q', '-b', 'topic')
    const t1 = r.commit('topic work', { 'b.txt': 'b\n' })
    r.git('checkout', '-q', 'main')
    const m1 = r.commit('main work', { 'c.txt': 'c\n' })
    r.commit('unused')
    r.git('reset', '-q', '--hard', m1)
    r.git('merge', '-q', '--no-ff', '-m', 'Merge topic', 'topic')
    const merge = r.git('rev-parse', 'HEAD')
    const got = await gitAdapter.collect({ repo: r.dir, scope: { commits: { range: `${c0}..HEAD` } }, blame: false })
    assert.deepEqual(new Set(shasOf(got.records)), new Set([merge, t1, m1]))
    const record = byId(got.records, `git:commit:${merge}`)
    assert.equal(record.meta.merge, true)
    assert.equal((record.meta.parents as string[]).length, 2)
    assert.equal(record.meta.files, 0)
    const files = ofKind(got.records, 'file_change')
    assert.deepEqual(files.map(f => f.meta.sha).sort(), [m1, t1].sort())
    assert.ok(!got.links.some(link => link.from === `git:commit:${merge}`))
  })

  test('the commit cap keeps the newest and warns', () => {
    const warnings: string[] = []
    const commits = [3, 1, 4, 1, 5, 9, 2, 6].map((n, i) => ({ committedMs: n, i }))
    const kept = newestCommits(commits, 3, warnings)
    assert.deepEqual(kept.map(c => c.committedMs), [9, 6, 5])
    assert.equal(warnings.length, 1)
    assert.match(warnings[0]!, /kept the newest 3/)
    const none: string[] = []
    assert.equal(newestCommits(commits, 8, none).length, 8)
    assert.deepEqual(none, [])
  })

  test('a folder that is not a repository is a warning, not a throw', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'not-git-'))
    made.push(dir)
    const got = await gitAdapter.collect({ repo: dir, scope: { commits: { range: 'HEAD~1..HEAD' } } })
    assert.deepEqual(got.records, [])
    assert.equal(got.warnings.length, 1)
    assert.match(got.warnings[0]!, /not a git repository/)
  })

  test('a bad range and an option-looking range are warnings', async () => {
    const r = repo()
    r.commit('one', { 'a.txt': 'a\n' })
    const got = await gitAdapter.collect({ repo: r.dir, scope: { commits: { range: 'nope..HEAD' } } })
    assert.deepEqual(got.records, [])
    assert.match(got.warnings.join('\n'), /git log for range nope\.\.HEAD failed/)
    const sneaky = await gitAdapter.collect({ repo: r.dir, scope: { commits: { range: '--output=/tmp/x' } } })
    assert.deepEqual(sneaky.records, [])
    assert.match(sneaky.warnings.join('\n'), /not a commit range/)
  })

  test('a runner that cannot start git is a warning', async () => {
    const broken: CommandRunner = async () => {
      throw new Error('spawn git ENOENT')
    }
    const got = await gitAdapter.collect({ repo: '/anywhere', scope: { commits: { range: 'a..b' } }, run: broken })
    assert.deepEqual(got.records, [])
    assert.match(got.warnings[0]!, /not a git repository.*ENOENT/)
  })
})

describe('git adapter: file changes', () => {
  test('records hunks, line ranges, counts and a contains link', async () => {
    const r = repo()
    const c0 = r.commit('setup', { 'src/x.ts': lines(30) })
    const changed = lines(30).replace('line 5\n', 'five\n').replace('line 20\nline 21\n', 'twenty\n')
    const c1 = r.commit('edit', { 'src/x.ts': changed, 'new.txt': 'hello\nworld\n' })
    const got = await gitAdapter.collect({ repo: r.dir, scope: { commits: { range: `${c0}..${c1}` } }, blame: false })
    const file = byId(got.records, `git:file:${c1}:src/x.ts`)
    assert.equal(file.title, 'M src/x.ts')
    assert.deepEqual(file.meta.hunks, [
      { oldStart: 2, oldLines: 7, newStart: 2, newLines: 7 },
      { oldStart: 17, oldLines: 8, newStart: 17, newLines: 7 }
    ])
    assert.deepEqual(file.ref, { kind: 'commit', repo: r.dir, sha: c1, path: 'src/x.ts', line: 2, lineEnd: 23 })
    assert.equal(file.meta.additions, 2)
    assert.equal(file.meta.deletions, 3)
    assert.equal(file.meta.status, 'M')
    assert.equal(file.meta.binary, false)
    assert.match(file.text, /^@@ -2,7 \+2,7 @@/)
    assert.match(file.text, /\+five/)
    const added = byId(got.records, `git:file:${c1}:new.txt`)
    assert.equal(added.meta.status, 'A')
    assert.deepEqual(added.ref, { kind: 'commit', repo: r.dir, sha: c1, path: 'new.txt', line: 1, lineEnd: 2 })
    const commit = byId(got.records, `git:commit:${c1}`)
    assert.equal(commit.meta.files, 2)
    assert.equal(commit.meta.additions, 4)
    assert.equal(commit.meta.deletions, 3)
    assert.ok(got.links.some(l => l.from === `git:commit:${c1}` && l.to === file.id && l.why === 'contains'))
  })

  test('a rename keeps the old path and status R; a deletion has status D', async () => {
    const r = repo()
    const c0 = r.commit('setup', { 'old/name.ts': lines(20), 'gone.txt': 'bye\n' })
    const c1 = r.commit('move', { 'old/name.ts': null, 'new/name.ts': lines(20).replace('line 10', 'ten'), 'gone.txt': null })
    const got = await gitAdapter.collect({ repo: r.dir, scope: { commits: { range: `${c0}..${c1}` } }, blame: false })
    const moved = byId(got.records, `git:file:${c1}:new/name.ts`)
    assert.equal(moved.title, 'R new/name.ts')
    assert.equal(moved.meta.status, 'R')
    assert.equal(moved.meta.oldPath, 'old/name.ts')
    assert.equal(moved.meta.additions, 1)
    const gone = byId(got.records, `git:file:${c1}:gone.txt`)
    assert.equal(gone.meta.status, 'D')
    assert.equal(gone.ref.kind === 'commit' && gone.ref.line, undefined)
  })

  test('a binary file is marked binary with no hunks', async () => {
    const r = repo()
    const c1 = r.commit('image', { 'logo.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 0, 255]) })
    const got = await gitAdapter.collect({ repo: r.dir, scope: { commits: { shas: [c1] } } })
    const file = byId(got.records, `git:file:${c1}:logo.png`)
    assert.equal(file.meta.binary, true)
    assert.equal(file.meta.status, 'A')
    assert.deepEqual(file.meta.hunks, [])
    assert.equal(file.ref.kind === 'commit' && file.ref.line, undefined)
    assert.match(file.text, /Binary/)
    assert.equal(ofKind(got.records, 'blame').length, 0)
  })

  test('a long patch is cut at a line boundary with a note', async () => {
    const r = repo()
    const c1 = r.commit('big', { 'big.txt': lines(800, 'a fairly long line of text number') })
    const got = await gitAdapter.collect({ repo: r.dir, scope: { commits: { shas: [c1] } } })
    const file = byId(got.records, `git:file:${c1}:big.txt`)
    assert.ok(file.text.length <= 3000, String(file.text.length))
    assert.match(file.text, /\n… cut$/)
    assert.match(file.text.split('\n').at(-2)!, /^\+a fairly long line of text number \d+$/)
    assert.equal(file.meta.additions, 800)
  })

  test('caps the files per commit and warns', async () => {
    const r = repo()
    const many = Object.fromEntries(Array.from({ length: 61 }, (_, i) => [`f/${String(i).padStart(2, '0')}.txt`, `${i}\n`]))
    const c1 = r.commit('many files', many)
    const got = await gitAdapter.collect({ repo: r.dir, scope: { commits: { shas: [c1] } } })
    assert.equal(ofKind(got.records, 'file_change').length, 60)
    assert.equal(byId(got.records, `git:commit:${c1}`).meta.files, 61)
    assert.match(got.warnings.join('\n'), /changed 61 files; kept the first 60/)
  })

  test('capText leaves short text alone', () => {
    assert.equal(capText('short', 10), 'short')
    const cut = capText('aaaa\nbbbb\ncccc\n', 12)
    assert.equal(cut, 'aaaa\n… cut')
  })
})

describe('git adapter: blame and refs', () => {
  test('blame names who last wrote the lines a change replaced', async () => {
    const r = repo()
    r.as('Ana')
    const ana = r.commit('Ana writes the server', { 'server/x.rs': lines(60) })
    r.as('Cy')
    const cy = r.commit('Cy tweaks the top', { 'server/x.rs': lines(60).replace('line 2\n', 'two\n') })
    r.as('Bob')
    const changed = lines(60).replace('line 2\n', 'two\n').replace(/line 4[0-9]\n/g, '').replace('line 50\n', 'fifty\n')
    const bob = r.commit('Bob rewrites the middle', { 'server/x.rs': changed })
    const got = await gitAdapter.collect({ repo: r.dir, scope: { commits: { shas: [bob] } } })
    const blame = byId(got.records, `git:blame:${bob}:server/x.rs`)
    assert.equal(blame.title, `Before ${bob.slice(0, 7)}, lines 40–50 of server/x.rs were last changed by Ana in ${ana.slice(0, 7)}`)
    assert.deepEqual(blame.ref, { kind: 'commit', repo: r.dir, sha: ana, path: 'server/x.rs', line: 40 })
    const previous = blame.meta.previous as { sha: string; author: string; lines: number; subject: string; at: number }[]
    assert.equal(previous[0]!.author, 'Ana')
    assert.equal(previous[0]!.subject, 'Ana writes the server')
    assert.equal(previous[0]!.lines, 11)
    assert.equal(previous[0]!.at, START + DAY)
    assert.match(blame.text, new RegExp(`^${ana.slice(0, 7)} Ana 2026-01-02 "Ana writes the server" \\(11 lines\\)$`))
    assert.ok(!previous.some(p => p.sha === cy))
    assert.ok(got.links.some(l => l.from === blame.id && l.to === `git:file:${bob}:server/x.rs` && l.why === 'touches'))
  })

  test('blame follows a rename to the old path and skips root commits and added files', async () => {
    const r = repo()
    r.as('Ana')
    const root = r.commit('root', { 'a.txt': lines(10) })
    r.as('Bob')
    r.git('mv', 'a.txt', 'b.txt')
    const moved = r.commit('move and edit', { 'b.txt': lines(10).replace('line 3', 'three'), 'c.txt': 'new\n' })
    const got = await gitAdapter.collect({ repo: r.dir, scope: { commits: { shas: [root, moved] } } })
    const blames = ofKind(got.records, 'blame')
    assert.deepEqual(blames.map(b => b.id), [`git:blame:${moved}:b.txt`])
    assert.equal(blames[0]!.meta.path, 'a.txt')
    assert.equal(blames[0]!.ref.kind === 'commit' && blames[0]!.ref.sha, root)
    const off = await gitAdapter.collect({ repo: r.dir, scope: { commits: { shas: [moved] } }, blame: false })
    assert.equal(ofKind(off.records, 'blame').length, 0)
  })

  test('refs pointing into the selected commits become ref records', async () => {
    const r = repo()
    const c0 = r.commit('before', { 'a.txt': 'a\n' })
    const c1 = r.commit('in range', { 'a.txt': 'b\n' })
    const c2 = r.commit('tip', { 'a.txt': 'c\n' })
    r.git('tag', 'v0', c0)
    r.git('tag', '-a', 'v1', '-m', 'release', c1)
    r.git('branch', 'keep', c1)
    r.git('update-ref', 'refs/remotes/origin/main', c2)
    r.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
    const got = await gitAdapter.collect({ repo: r.dir, scope: { commits: { range: `${c0}..${c2}` } }, blame: false })
    const refs = ofKind(got.records, 'ref')
    assert.deepEqual(refs.map(ref => ref.id).sort(), ['git:ref:refs/heads/keep', 'git:ref:refs/heads/main', 'git:ref:refs/remotes/origin/main', 'git:ref:refs/tags/v1'])
    const tag = byId(got.records, 'git:ref:refs/tags/v1')
    assert.deepEqual(tag.ref, { kind: 'ref', repo: r.dir, name: 'refs/tags/v1', sha: c1 })
    assert.deepEqual(tag.meta, { sha: c1, type: 'tag' })
    assert.equal(tag.title, 'v1')
    assert.equal(tag.at, START + 2 * DAY)
    assert.equal(byId(got.records, 'git:ref:refs/remotes/origin/main').meta.type, 'remote')
    assert.equal(byId(got.records, 'git:ref:refs/heads/keep').meta.type, 'branch')
    assert.ok(got.links.some(l => l.from === tag.id && l.to === `git:commit:${c1}` && l.why === 'mentions'))
  })
})

describe('git helpers', () => {
  test('githubRepoOf reads https and ssh origin remotes', async () => {
    const r = repo()
    assert.equal(await githubRepoOf(r.dir), null)
    r.git('remote', 'add', 'origin', 'https://github.com/acme/widgets.git')
    assert.equal(await githubRepoOf(r.dir), 'acme/widgets')
    r.git('remote', 'set-url', 'origin', 'git@github.com:acme/widgets.git')
    assert.equal(await githubRepoOf(r.dir), 'acme/widgets')
    r.git('remote', 'set-url', 'origin', 'https://gitlab.com/acme/widgets.git')
    assert.equal(await githubRepoOf(r.dir), null)
  })

  test('parseGithubRemote accepts the usual URL shapes', () => {
    assert.equal(parseGithubRemote('https://github.com/a-b/c.d'), 'a-b/c.d')
    assert.equal(parseGithubRemote('https://user@github.com/o/n.git/'), 'o/n')
    assert.equal(parseGithubRemote('ssh://git@github.com/o/n.git'), 'o/n')
    assert.equal(parseGithubRemote('ssh://git@ssh.github.com:443/o/n.git'), 'o/n')
    assert.equal(parseGithubRemote('git@github.com:o/n'), 'o/n')
    assert.equal(parseGithubRemote('https://github.com.evil.io/o/n'), null)
    assert.equal(parseGithubRemote('/local/path'), null)
  })

  test('githubUrl builds commit and blob URLs', () => {
    assert.equal(githubUrl('o/n', 'abc'), 'https://github.com/o/n/commit/abc')
    assert.equal(githubUrl('o/n', 'abc', 'src/a b.ts'), 'https://github.com/o/n/blob/abc/src/a%20b.ts')
    assert.equal(githubUrl('o/n', 'abc', 'src/a.ts', 10), 'https://github.com/o/n/blob/abc/src/a.ts#L10')
    assert.equal(githubUrl('o/n', 'abc', 'src/a.ts', 10, 20), 'https://github.com/o/n/blob/abc/src/a.ts#L10-L20')
    assert.equal(githubUrl('o/n', 'abc', 'src/a.ts', 10, 10), 'https://github.com/o/n/blob/abc/src/a.ts#L10')
  })

  test('fileHistory follows renames and diffOf returns a patch', async () => {
    const r = repo()
    r.as('Ana')
    const c1 = r.commit('create', { 'a.txt': lines(10) })
    r.as('Bob')
    r.git('mv', 'a.txt', 'b.txt')
    const c2 = r.commit('rename', {})
    const c3 = r.commit('edit', { 'b.txt': lines(10).replace('line 1\n', 'one\n') })
    const history = await fileHistory(r.dir, 'b.txt')
    assert.deepEqual(history.map(h => h.sha), [c3, c2, c1])
    assert.deepEqual(history[2], { sha: c1, at: START + DAY, author: 'Ana', subject: 'create' })
    assert.equal((await fileHistory(r.dir, 'b.txt', undefined, 1)).length, 1)
    const patch = await diffOf(r.dir, c3)
    assert.match(patch, /^diff --git a\/b\.txt b\/b\.txt/)
    assert.match(patch, /\+one/)
    assert.equal(await diffOf(r.dir, c3, 'nothing.txt'), '')
    assert.equal(await diffOf(r.dir, 'not-a-sha'), '')
  })
})
