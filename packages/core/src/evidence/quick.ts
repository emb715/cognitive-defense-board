/**
 * Quick start for explaining a change: one box that takes a PR link, `owner/repo#298`, `#298`, a
 * list of PRs, a branch or a commit range, and the local clones it could be about.
 *
 * Reading the box is pure (`parseWhat`). Finding clones reads `.git/config` files under the usual
 * project folders, one or two levels down, capped and cached; it never runs a network command.
 * Naming the change from a PR title runs `gh pr view`, read-only.
 */
import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { parseGithubRemote } from './git.ts'
import { runCommand } from './run.ts'
import type { ChangeScope, CommandRunner } from './types.ts'

// --- reading the box -----------------------------------------------------------------------------

/** What the box asks for. `github` is "owner/name" when the text names it, `name` when only the repo name. */
export type What =
  | { kind: 'empty' }
  | { kind: 'prs'; prs: number[]; github?: string; name?: string }
  | { kind: 'branch'; branch: string }
  | { kind: 'range'; range: string }
  | { kind: 'invalid'; error: string }

const PR_URL = /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pulls?\/(\d+)(?:[/?#].*)?$/i
const PR_REF = /^(?:(?:([A-Za-z0-9_.-]+)\/)?([A-Za-z0-9_.-]+))?#(\d+)$/
const BARE_NUMBER = /^\d+$/
// A git ref name, loosely: no spaces, no `..`, nothing git refuses outright.
const REF = /^(?!-)(?!.*\/\/)(?!.*@\{)[^\s~^:?*[\\]+(?<![./])$/
const RANGE = /^([^\s.][^\s]*?)(\.\.\.?)([^\s.][^\s]*)$/

/** One PR token: a GitHub PR URL, `owner/name#n`, `name#n`, `#n` or a bare number. */
function prToken(token: string): { pr: number; github?: string; name?: string } | null {
  const url = PR_URL.exec(token)
  if (url) return { pr: Number(url[3]), github: `${url[1]}/${url[2]}` }
  const ref = PR_REF.exec(token)
  if (ref) return { pr: Number(ref[3]), github: ref[1] ? `${ref[1]}/${ref[2]}` : undefined, name: ref[1] ? undefined : ref[2] }
  if (BARE_NUMBER.test(token)) return { pr: Number(token) }
  return null
}

/**
 * Read the box. PRs may be listed, separated by spaces, commas or new lines, as long as they name
 * one repository. Anything with `..` is a commit range; one word that could be a ref is a branch.
 */
export function parseWhat(text: string): What {
  const trimmed = text.trim()
  if (!trimmed) return { kind: 'empty' }
  const tokens = trimmed.split(/[\s,]+/).filter(Boolean)
  const prs = tokens.map(prToken)
  if (prs.every(p => p !== null)) {
    const numbers = [...new Set(prs.map(p => p!.pr))].filter(n => n > 0)
    if (numbers.length === 0) return { kind: 'invalid', error: 'A PR number starts at 1.' }
    const githubs = [...new Set(prs.map(p => p!.github?.toLowerCase()).filter(Boolean))]
    const names = [...new Set(prs.map(p => p!.name?.toLowerCase()).filter(Boolean))]
    const github = prs.find(p => p!.github)?.github
    const name = prs.find(p => p!.name)?.name
    if (githubs.length > 1 || names.length > 1 || (github && name && github.split('/')[1]!.toLowerCase() !== name.toLowerCase())) {
      return { kind: 'invalid', error: 'These PRs are in different repositories: explain one repository at a time.' }
    }
    return { kind: 'prs', prs: numbers, ...(github ? { github } : name ? { name } : {}) }
  }
  if (tokens.length > 1) {
    return { kind: 'invalid', error: 'Give a PR link, #298, a list of PRs, one branch name or a commit range like abc..def.' }
  }
  const range = RANGE.exec(trimmed)
  if (range) return { kind: 'range', range: trimmed }
  if (REF.test(trimmed) && !trimmed.includes('..')) return { kind: 'branch', branch: trimmed }
  return { kind: 'invalid', error: `"${trimmed.slice(0, 60)}" is not a PR, a branch name or a commit range.` }
}

// --- local clones --------------------------------------------------------------------------------

/** A git folder on this computer. `usedAt` is when a change last used it; `touchedAt` when git last wrote to it. */
export type LocalRepo = { path: string; name: string; github: string | null; usedAt?: number; touchedAt: number }

/** Where people usually keep clones, under the home folder. */
export const PROJECT_DIRS = ['projects', 'code', 'src', 'dev', 'Developer', 'repos', 'work', 'git', 'workspace', 'github']
const MAX_DISCOVERED = 200
const MAX_DIRS_PER_LEVEL = 400
const CACHE_MS = 5 * 60_000

/** The origin remote in a `.git/config`, as "owner/name" when it is on GitHub. */
export function originOf(config: string): string | null {
  let inOrigin = false
  for (const line of config.split('\n')) {
    const section = /^\s*\[(.+)\]\s*$/.exec(line)
    if (section) {
      inOrigin = /^remote\s+"origin"$/.test(section[1]!.trim())
      continue
    }
    const url = inOrigin && /^\s*url\s*=\s*(.+?)\s*$/.exec(line)
    if (url) return parseGithubRemote(url[1]!)
  }
  return null
}

/** The `.git` folder of a working tree, its GitHub origin and when git last wrote to it; null when it is not a clone. */
async function cloneAt(path: string): Promise<LocalRepo | null> {
  const git = join(path, '.git')
  const info = await stat(git).catch(() => null)
  if (!info) return null
  // A worktree or submodule has a `.git` file pointing elsewhere: follow it once.
  let dir = git
  if (info.isFile()) {
    const pointer = /^gitdir:\s*(.+)$/m.exec(await readFile(git, 'utf8').catch(() => ''))
    if (!pointer) return null
    dir = pointer[1]!.trim()
    if (!dir.startsWith('/')) dir = join(path, dir)
  }
  // A worktree's config lives in the main repository: `commondir` says where.
  const common = (await readFile(join(dir, 'commondir'), 'utf8').catch(() => '')).trim()
  const configDir = common ? (common.startsWith('/') ? common : join(dir, common)) : dir
  const config = await readFile(join(configDir, 'config'), 'utf8').catch(() => '')
  const times = await Promise.all(['index', 'HEAD', 'FETCH_HEAD'].map(f => stat(join(dir, f)).then(s => s.mtimeMs, () => 0)))
  return { path, name: basename(path), github: originOf(config), touchedAt: Math.max(info.mtimeMs, ...times) }
}

const subdirs = async (dir: string) =>
  (await readdir(dir, { withFileTypes: true }).catch(() => []))
    .filter(e => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules')
    .slice(0, MAX_DIRS_PER_LEVEL)
    .map(e => join(dir, e.name))

/** Clones one or two levels under the usual project folders of `home`, newest first, at most `cap`. */
export async function discoverRepos(home: string = homedir(), dirs: string[] = PROJECT_DIRS, cap = MAX_DISCOVERED): Promise<LocalRepo[]> {
  const found: LocalRepo[] = []
  for (const top of dirs.map(d => join(home, d))) {
    for (const level1 of await subdirs(top)) {
      if (found.length >= cap) break
      const repo = await cloneAt(level1)
      if (repo) {
        found.push(repo)
        continue
      }
      // `~/projects/org/app`: one more level, never inside a clone.
      for (const level2 of await subdirs(level1)) {
        if (found.length >= cap) break
        const inner = await cloneAt(level2)
        if (inner) found.push(inner)
      }
    }
  }
  return found.sort((a, b) => b.touchedAt - a.touchedAt)
}

let cache: { at: number; home: string; repos: Promise<LocalRepo[]> } | null = null

/** `discoverRepos` for the home folder, kept for a few minutes. */
export function cachedDiscovery(options: { home?: string; refresh?: boolean } = {}): Promise<LocalRepo[]> {
  const home = options.home ?? homedir()
  if (!cache || options.refresh || cache.home !== home || Date.now() - cache.at > CACHE_MS) {
    cache = { at: Date.now(), home, repos: discoverRepos(home).catch(() => []) }
  }
  return cache.repos
}

/**
 * The repos for the picker: those previous changes used (newest use first), then discovered ones
 * (newest git activity first), each folder once.
 */
export async function knownRepos(used: Array<{ path: string; at: number }>, discovered: LocalRepo[]): Promise<LocalRepo[]> {
  const latest = new Map<string, number>()
  for (const u of used) latest.set(u.path, Math.max(latest.get(u.path) ?? 0, u.at))
  const fromChanges = (
    await Promise.all(
      [...latest].map(async ([path, at]) => {
        const seen = discovered.find(d => d.path === path)
        const repo = seen ?? (await cloneAt(path))
        return repo ? [{ ...repo, usedAt: at }] : []
      })
    )
  ).flat()
  fromChanges.sort((a, b) => b.usedAt - a.usedAt)
  const rest = discovered.filter(d => !latest.has(d.path)).sort((a, b) => b.touchedAt - a.touchedAt)
  return [...fromChanges, ...rest]
}

/**
 * The clones a PR's repository could be in: an exact "owner/name" match on the GitHub origin, or,
 * when only the name is known, a matching repo or folder name. Order is kept, so used repos win.
 */
export function matchRepos(repos: LocalRepo[], wanted: { github?: string; name?: string }): LocalRepo[] {
  if (wanted.github) {
    const g = wanted.github.toLowerCase()
    return repos.filter(r => r.github?.toLowerCase() === g)
  }
  if (wanted.name) {
    const n = wanted.name.toLowerCase()
    return repos.filter(r => r.github?.split('/')[1]?.toLowerCase() === n || (!r.github && r.name.toLowerCase() === n))
  }
  return []
}

// --- from the box to a scope ---------------------------------------------------------------------

export type Resolved =
  | { ok: true; scope: ChangeScope; name: string; repo: LocalRepo | null; summary: string; warnings: string[] }
  | { ok: false; error: string; needsRepo?: string }

/**
 * Turn the box and the picked folder (if any) into a scope and a default name. A PR that names its
 * repository goes to the clone whose origin matches; when none does, the person is asked for the folder.
 */
export async function resolveWhat(
  text: string,
  picked: LocalRepo | null,
  repos: LocalRepo[],
  run: CommandRunner = runCommand
): Promise<Resolved> {
  const what = parseWhat(text)
  if (what.kind === 'invalid') return { ok: false, error: what.error }
  if (what.kind === 'empty') {
    return picked ? { ok: true, scope: { repo: picked.path }, name: '', repo: picked, summary: '', warnings: [] } : { ok: false, error: '' }
  }

  if (what.kind === 'prs') {
    const label = what.github ?? what.name
    let repo = picked
    if (label) {
      const pickedMatches = picked && matchRepos([picked], what).length > 0
      if (!pickedMatches) {
        const matches = matchRepos(repos, what)
        if (matches.length === 0) {
          return {
            ok: false,
            needsRepo: label,
            error: picked ? `${picked.name} is ${picked.github ? `a clone of ${picked.github}` : 'not on GitHub'}, not ${label}. Pick the folder where ${label} is cloned.` : `No clone of ${label} found on this computer. Pick the folder where it is cloned.`
          }
        }
        repo = matches[0]!
      }
    }
    if (!repo) return { ok: false, needsRepo: '', error: `Pick the repository ${what.prs.length > 1 ? 'these PRs are' : `PR #${what.prs[0]} is`} in.` }
    const title = await prTitle(repo.path, what.prs[0]!, run)
    const more = what.prs.length > 1 ? ` (+${what.prs.length - 1} more PR${what.prs.length > 2 ? 's' : ''})` : ''
    const prs = what.prs.map(n => `#${n}`).join(' ')
    return {
      ok: true,
      scope: { repo: repo.path, prs: what.prs },
      name: `${title ?? `PR #${what.prs[0]}`}${more}`,
      repo,
      summary: `PR${what.prs.length > 1 ? 's' : ''} ${prs}${repo.github ? ` in ${repo.github}` : ''}`,
      warnings: title === null ? ['Could not read the PR title with gh; name it yourself.'] : []
    }
  }

  if (!picked) return { ok: false, needsRepo: '', error: `Pick the repository ${what.kind === 'branch' ? 'the branch' : 'the commits'} are in.` }
  if (what.kind === 'branch') {
    const known = await run(['git', '-C', picked.path, 'rev-parse', '--verify', '--quiet', `refs/heads/${what.branch}`], { timeoutMs: 10_000 }).catch(() => ({ code: 1, stdout: '', stderr: '' }))
    return {
      ok: true,
      scope: { repo: picked.path, branch: { name: what.branch } },
      name: what.branch,
      repo: picked,
      summary: `branch ${what.branch}`,
      warnings: known.code === 0 ? [] : [`No local branch ${what.branch} in ${picked.name}; collecting may find nothing.`]
    }
  }
  return { ok: true, scope: { repo: picked.path, commits: { range: what.range } }, name: `Commits ${what.range}`, repo: picked, summary: `commits ${what.range}`, warnings: [] }
}

/** A PR's title with `gh pr view`, or null when gh can't say. */
async function prTitle(repo: string, pr: number, run: CommandRunner): Promise<string | null> {
  const result = await run(['gh', 'pr', 'view', String(pr), '--json', 'title', '--jq', '.title'], { cwd: repo, timeoutMs: 20_000 }).catch(() => null)
  const title = result?.code === 0 ? result.stdout.trim() : ''
  return title ? title.slice(0, 110) : null
}
