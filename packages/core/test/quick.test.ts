import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { discoverRepos, knownRepos, matchRepos, originOf, parseWhat, resolveWhat, type LocalRepo } from '../src/evidence/quick.ts'
import type { CommandRunner } from '../src/evidence/types.ts'

describe('parseWhat: the one box', () => {
  test('a GitHub PR link, with or without a tab or anchor', () => {
    assert.deepEqual(parseWhat('https://github.com/owner/repo/pull/298'), { kind: 'prs', prs: [298], github: 'owner/repo' })
    assert.deepEqual(parseWhat('  https://github.com/o-1/r.js/pull/7/files#diff-abc '), { kind: 'prs', prs: [7], github: 'o-1/r.js' })
    assert.deepEqual(parseWhat('http://www.github.com/a/b/pull/3?w=1'), { kind: 'prs', prs: [3], github: 'a/b' })
  })

  test('owner/repo#298, repo#298, #298 and a bare number', () => {
    assert.deepEqual(parseWhat('owner/repo#298'), { kind: 'prs', prs: [298], github: 'owner/repo' })
    assert.deepEqual(parseWhat('repo#298'), { kind: 'prs', prs: [298], name: 'repo' })
    assert.deepEqual(parseWhat('#298'), { kind: 'prs', prs: [298] })
    assert.deepEqual(parseWhat('298'), { kind: 'prs', prs: [298] })
  })

  test('a list of PRs in one repository, deduplicated', () => {
    assert.deepEqual(parseWhat('#298 #304, #298\n305'), { kind: 'prs', prs: [298, 304, 305] })
    assert.deepEqual(parseWhat('https://github.com/o/r/pull/1 #2 o/r#3'), { kind: 'prs', prs: [1, 2, 3], github: 'o/r' })
    assert.deepEqual(parseWhat('r#1 O/R#2'), { kind: 'prs', prs: [1, 2], github: 'O/R' })
  })

  test('PRs from two repositories are refused', () => {
    assert.equal(parseWhat('o/a#1 o/b#2').kind, 'invalid')
    assert.equal(parseWhat('a#1 b#2').kind, 'invalid')
    assert.equal(parseWhat('https://github.com/o/a/pull/1 b#2').kind, 'invalid')
    assert.equal(parseWhat('#0').kind, 'invalid')
  })

  test('a commit range, two or three dots', () => {
    assert.deepEqual(parseWhat('abc123..def456'), { kind: 'range', range: 'abc123..def456' })
    assert.deepEqual(parseWhat('main...feat/x'), { kind: 'range', range: 'main...feat/x' })
  })

  test('a branch name', () => {
    assert.deepEqual(parseWhat('feat/login'), { kind: 'branch', branch: 'feat/login' })
    assert.deepEqual(parseWhat('emb/quick-start-3b1dac'), { kind: 'branch', branch: 'emb/quick-start-3b1dac' })
  })

  test('empty, and things that are none of these', () => {
    assert.deepEqual(parseWhat('   '), { kind: 'empty' })
    assert.equal(parseWhat('fix the login bug').kind, 'invalid')
    assert.equal(parseWhat('-rf').kind, 'invalid')
    assert.equal(parseWhat('a..').kind, 'invalid')
    assert.equal(parseWhat('feat:x').kind, 'invalid')
    assert.equal(parseWhat('https://github.com/o/r/issues/4').kind, 'invalid')
  })
})

describe('originOf', () => {
  test('reads the origin remote of a git config, ignoring other remotes', () => {
    const config = '[core]\n\tbare = false\n[remote "upstream"]\n\turl = git@github.com:up/r.git\n[remote "origin"]\n\turl = https://github.com/me/r.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n'
    assert.equal(originOf(config), 'me/r')
    assert.equal(originOf('[remote "origin"]\n\turl = https://gitlab.com/me/r.git\n'), null)
    assert.equal(originOf('[core]\n'), null)
  })
})

/** A fake home with clones at one and two levels, a worktree, and folders that are not clones. */
function fakeHome() {
  const home = mkdtempSync(join(tmpdir(), 'cdb-home-'))
  const clone = (rel: string, origin: string | null, at: number) => {
    const git = join(home, rel, '.git')
    mkdirSync(git, { recursive: true })
    writeFileSync(join(git, 'config'), origin ? `[remote "origin"]\n\turl = ${origin}\n` : '[core]\n')
    writeFileSync(join(git, 'HEAD'), 'ref: refs/heads/main\n')
    const t = new Date(at)
    utimesSync(join(git, 'HEAD'), t, t)
    utimesSync(git, t, t)
    return join(home, rel)
  }
  const app = clone('projects/app', 'git@github.com:acme/app.git', 2_000_000_000_000)
  const lib = clone('code/org/lib', 'https://github.com/acme/lib', 1_900_000_000_000)
  const plain = clone('src/notes', null, 1_800_000_000_000)
  clone('projects/a/b/too-deep', 'git@github.com:acme/deep.git', 2_100_000_000_000)
  mkdirSync(join(home, 'projects', 'not-a-repo'), { recursive: true })
  mkdirSync(join(home, 'Documents', 'stray'), { recursive: true })
  // A worktree: a `.git` file pointing into the main clone, whose config it shares.
  const wtGit = join(app, '.git', 'worktrees', 'wt')
  mkdirSync(wtGit, { recursive: true })
  writeFileSync(join(wtGit, 'commondir'), '../..\n')
  writeFileSync(join(wtGit, 'HEAD'), 'ref: refs/heads/wt\n')
  mkdirSync(join(home, 'work', 'app-wt'), { recursive: true })
  writeFileSync(join(home, 'work', 'app-wt', '.git'), `gitdir: ${wtGit}\n`)
  return { home, app, lib, plain }
}

describe('discoverRepos and knownRepos', () => {
  test('finds clones one or two levels under project folders, newest first, with their GitHub origin', async () => {
    const { home, app, lib, plain } = fakeHome()
    const repos = await discoverRepos(home)
    const byPath = Object.fromEntries(repos.map(r => [r.path, r.github]))
    assert.equal(byPath[app], 'acme/app')
    assert.equal(byPath[lib], 'acme/lib')
    assert.equal(byPath[plain], null)
    assert.equal(byPath[join(home, 'work', 'app-wt')], 'acme/app', 'a worktree reads its main clone\'s config')
    assert.ok(!repos.some(r => r.github === 'acme/deep'), 'three levels down is not looked at')
    assert.ok(!repos.some(r => r.path.includes('Documents') || r.path.endsWith('not-a-repo')))
    const order = repos.filter(r => [app, lib, plain].includes(r.path)).map(r => r.path)
    assert.deepEqual(order, [app, lib, plain])
  })

  test('stops at the cap', async () => {
    const { home } = fakeHome()
    assert.equal((await discoverRepos(home, undefined, 2)).length, 2)
  })

  test('repos used by changes come first, newest use first, each folder once', async () => {
    const { home, app, lib, plain } = fakeHome()
    const discovered = await discoverRepos(home)
    const repos = await knownRepos([{ path: plain, at: 10 }, { path: lib, at: 30 }, { path: plain, at: 20 }, { path: '/nowhere/gone', at: 99 }], discovered)
    assert.deepEqual(repos.slice(0, 2).map(r => [r.path, r.usedAt]), [[lib, 30], [plain, 20]])
    assert.equal(repos[2]!.path, app, 'then the rest, newest git activity first')
    assert.equal(new Set(repos.map(r => r.path)).size, repos.length)
    assert.ok(!repos.some(r => r.path === '/nowhere/gone'), 'a folder that is gone is left out')
  })
})

const repo = (path: string, github: string | null, extra: Partial<LocalRepo> = {}): LocalRepo => ({ path, name: path.split('/').pop()!, github, touchedAt: 0, ...extra })

describe('matchRepos', () => {
  const repos = [repo('/p/app', 'acme/app'), repo('/p/app-fork', 'me/app'), repo('/p/lib', 'acme/lib'), repo('/p/notes', null)]
  test('owner/name matches the origin exactly, ignoring case', () => {
    assert.deepEqual(matchRepos(repos, { github: 'ACME/App' }).map(r => r.path), ['/p/app'])
    assert.deepEqual(matchRepos(repos, { github: 'acme/other' }), [])
  })
  test('a bare name matches the repo name of any origin, or the folder of a clone not on GitHub', () => {
    assert.deepEqual(matchRepos(repos, { name: 'app' }).map(r => r.path), ['/p/app', '/p/app-fork'])
    assert.deepEqual(matchRepos(repos, { name: 'notes' }).map(r => r.path), ['/p/notes'])
  })
  test('nothing to match on matches nothing', () => {
    assert.deepEqual(matchRepos(repos, {}), [])
  })
})

describe('resolveWhat', () => {
  const repos = [repo('/p/app', 'acme/app'), repo('/p/lib', 'acme/lib')]
  const calls: string[][] = []
  const gh: CommandRunner = async (argv, options) => {
    calls.push([...argv, `cwd=${options?.cwd ?? ''}`])
    if (argv[0] === 'gh') return argv[3] === '298' ? { code: 0, stdout: 'Global quests in the server\n', stderr: '' } : { code: 1, stdout: '', stderr: 'no' }
    if (argv.includes('refs/heads/feat/x')) return { code: 0, stdout: 'abc\n', stderr: '' }
    return { code: 1, stdout: '', stderr: '' }
  }

  test('a PR link finds its clone and names the change after the PR title', async () => {
    const r = await resolveWhat('https://github.com/acme/app/pull/298', null, repos, gh)
    assert.ok(r.ok)
    assert.deepEqual(r.scope, { repo: '/p/app', prs: [298] })
    assert.equal(r.name, 'Global quests in the server')
    assert.equal(r.summary, 'PR #298 in acme/app')
    assert.ok(calls.some(c => c.join(' ') === 'gh pr view 298 --json title --jq .title cwd=/p/app'))
  })

  test('a PR in a repo with no clone asks for the folder', async () => {
    const r = await resolveWhat('acme/web#5', null, repos, gh)
    assert.equal(r.ok, false)
    assert.equal(!r.ok && r.needsRepo, 'acme/web')
    const wrong = await resolveWhat('acme/web#5', repos[1]!, repos, gh)
    assert.match(!wrong.ok ? wrong.error : '', /a clone of acme\/lib, not acme\/web/)
  })

  test('the matching clone wins over a picked folder of another repo; a matching pick is kept', async () => {
    const other = await resolveWhat('acme/app#7', repos[1]!, repos, gh)
    assert.ok(other.ok && other.repo?.path === '/p/app')
    const picked = repo('/elsewhere/app', 'acme/app')
    const kept = await resolveWhat('acme/app#7', picked, repos, gh)
    assert.ok(kept.ok && kept.repo?.path === '/elsewhere/app')
  })

  test('#298 needs a picked repo; a title gh cannot read falls back to the number', async () => {
    const none = await resolveWhat('#298', null, repos, gh)
    assert.equal(none.ok, false)
    assert.equal(!none.ok && none.needsRepo, '')
    const r = await resolveWhat('#7 #8 #9', repos[0]!, repos, gh)
    assert.ok(r.ok)
    assert.equal(r.name, 'PR #7 (+2 more PRs)')
    assert.equal(r.warnings.length, 1)
  })

  test('a branch or a range in the picked repo', async () => {
    const b = await resolveWhat('feat/x', repos[0]!, repos, gh)
    assert.ok(b.ok)
    assert.deepEqual(b.scope, { repo: '/p/app', branch: { name: 'feat/x' } })
    assert.equal(b.name, 'feat/x')
    assert.deepEqual(b.warnings, [])
    const missing = await resolveWhat('feat/none', repos[0]!, repos, gh)
    assert.ok(missing.ok && missing.warnings.length === 1)
    const range = await resolveWhat('a1..b2', repos[0]!, repos, gh)
    assert.ok(range.ok)
    assert.deepEqual(range.scope, { repo: '/p/app', commits: { range: 'a1..b2' } })
    assert.equal((await resolveWhat('feat/x', null, repos, gh)).ok, false)
  })

  test('an empty box with a picked repo is just the repo; invalid text says why', async () => {
    const r = await resolveWhat('', repos[0]!, repos, gh)
    assert.ok(r.ok)
    assert.deepEqual(r.scope, { repo: '/p/app' })
    const bad = await resolveWhat('fix the bug', null, repos, gh)
    assert.match(!bad.ok ? bad.error : '', /Give a PR link/)
  })
})
