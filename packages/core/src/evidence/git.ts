/**
 * Git adapter: turns the commits a piece of work covers into evidence records.
 *
 * Records (ids are stable; other modules link to them):
 * - commit       `git:commit:<sha>`            meta {sha, short, parents, author, email, committedAt, merge, files, additions, deletions}
 * - file_change  `git:file:<sha>:<path>`       meta {sha, path, oldPath?, status, additions, deletions, binary, hunks}
 * - blame        `git:blame:<sha>:<path>`      meta {path, line, lineEnd, previous: [{sha, author, at, subject, lines}]}
 * - ref          `git:ref:<refname>`           meta {sha, type}
 *
 * Every git call goes through `git -C <repo>` with machine formats (%x1f fields, %x1e records),
 * never human output, and never through a shell.
 */
import { runCommand } from './run.ts'
import { EVIDENCE_LIMITS } from './types.ts'
import type { Adapter, ChangeScope, Collected, CommandRunner, EvidenceLink, EvidenceRecord } from './types.ts'

export type GitInput = { repo: string; scope: ChangeScope; run?: CommandRunner; blame?: boolean }

const FS = '\x1f'
const RS = '\x1e'
const DIFF_CAP = 200 * 1024
const CUT_NOTE = '… cut'
const PATCH_BATCH = 50
const LOG_FORMAT = '--format=%x1e%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%cI%x1f%ct%x1f%s%x1f%b'

type Commit = {
  sha: string
  parents: string[]
  author: string
  email: string
  at: number
  committedAt: string
  committedMs: number
  subject: string
  body: string
}

type Hunk = { oldStart: number; oldLines: number; newStart: number; newLines: number }

type FileDiff = {
  path: string
  oldPath?: string
  status: 'A' | 'M' | 'D' | 'R'
  additions: number
  deletions: number
  binary: boolean
  hunks: Hunk[]
  /** Old-file line ranges [start, end] this change removed or replaced: what blame looks at. */
  removed: [number, number][]
  patch: string
}

type GitResult = { ok: boolean; out: string; err: string }
type Git = (args: readonly string[]) => Promise<GitResult>

/** A git runner bound to one repo, with config that would change output formats pinned off. */
function gitIn(repo: string, run: CommandRunner): Git {
  const base = ['git', '-C', repo, '-c', 'core.quotePath=false', '-c', 'color.ui=never', '-c', 'log.showSignature=false']
  return async args => {
    try {
      const result = await run([...base, ...args])
      return { ok: result.code === 0, out: result.stdout, err: result.stderr.trim() }
    } catch (error) {
      return { ok: false, out: '', err: error instanceof Error ? error.message : String(error) }
    }
  }
}

function firstLine(text: string): string {
  return text.split('\n')[0] ?? ''
}

/** Cuts text to at most `max` chars at a line boundary, ending with a note that it was cut. */
export function capText(text: string, max: number): string {
  if (text.length <= max) return text
  const room = Math.max(0, max - CUT_NOTE.length - 1)
  const slice = text.slice(0, room)
  const lastBreak = slice.lastIndexOf('\n')
  const kept = lastBreak > 0 ? slice.slice(0, lastBreak) : slice
  return `${kept}\n${CUT_NOTE}`
}

function capLine(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

/** A revision or path that starts with '-' would be read as an option; refuse it. */
function looksLikeOption(value: string): boolean {
  return value.startsWith('-')
}

// --- choosing commits ------------------------------------------------------------------------------

type Selection = { label: string; options: string[]; revs: string[] }

/** The default branch to compare a branch against: origin's HEAD, else main, else master. */
async function defaultBase(git: Git): Promise<string | null> {
  const originHead = await git(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'])
  if (originHead.ok && originHead.out.trim()) return originHead.out.trim()
  for (const name of ['refs/heads/main', 'refs/heads/master']) {
    const found = await git(['rev-parse', '--verify', '--quiet', name])
    if (found.ok) return name
  }
  return null
}

/** Resolves each listed SHA to a full commit id, warning about the ones git doesn't know. */
async function resolveShas(git: Git, shas: string[], warnings: string[]): Promise<string[]> {
  const full: string[] = []
  for (const sha of shas) {
    if (looksLikeOption(sha)) {
      warnings.push(`skipped commit "${sha}": not a commit id`)
      continue
    }
    const found = await git(['rev-parse', '--verify', '--quiet', '--end-of-options', `${sha}^{commit}`])
    if (found.ok && found.out.trim()) full.push(found.out.trim())
    else warnings.push(`commit ${sha} is not in this repository`)
  }
  return full
}

/** Turns the scope into the git log selections whose union is the work's commits. */
async function selectionsFor(git: Git, scope: ChangeScope, warnings: string[]): Promise<Selection[]> {
  const out: Selection[] = []
  const range = scope.commits?.range
  if (range) {
    if (looksLikeOption(range)) warnings.push(`skipped range "${range}": not a commit range`)
    else out.push({ label: `range ${range}`, options: [], revs: [range] })
  }
  const shas = scope.commits?.shas ?? []
  if (shas.length) {
    const full = await resolveShas(git, shas, warnings)
    if (full.length) out.push({ label: 'listed commits', options: ['--no-walk=unsorted'], revs: full })
  }
  const branch = scope.branch
  if (branch) {
    const base = branch.base ?? (await defaultBase(git))
    if (!base) warnings.push(`branch ${branch.name}: no base branch found (no origin/HEAD, main or master)`)
    else if (looksLikeOption(base) || looksLikeOption(branch.name)) warnings.push(`skipped branch "${branch.name}": not a branch name`)
    else out.push({ label: `branch ${branch.name} against ${base}`, options: [], revs: [`${base}..${branch.name}`] })
  }
  if (!range && !shas.length && !branch && (scope.since || scope.until)) {
    const options: string[] = []
    if (scope.since) options.push(`--since=${scope.since}`)
    if (scope.until) options.push(`--until=${scope.until}`)
    out.push({ label: `commits on HEAD ${scope.since ?? '…'} to ${scope.until ?? 'now'}`, options, revs: ['HEAD'] })
  }
  return out
}

function parseLog(out: string): Commit[] {
  const commits: Commit[] = []
  for (const record of out.split(RS)) {
    if (!record.trim()) continue
    const [sha = '', parents = '', author = '', email = '', at = '0', committedAt = '', committedMs = '0', subject = '', ...rest] = record.split(FS)
    commits.push({
      sha: sha.trim(),
      parents: parents.trim() ? parents.trim().split(' ') : [],
      author,
      email,
      at: Number(at) * 1000,
      committedAt,
      committedMs: Number(committedMs) * 1000,
      subject,
      body: rest.join(FS).trim()
    })
  }
  return commits
}

/** Keeps the newest `cap` commits (by commit time), warning when it had to drop some. */
export function newestCommits<T extends { committedMs: number }>(commits: T[], cap: number, warnings: string[]): T[] {
  const sorted = commits
    .map((commit, index) => ({ commit, index }))
    .sort((a, b) => b.commit.committedMs - a.commit.committedMs || a.index - b.index)
    .map(entry => entry.commit)
  if (sorted.length <= cap) return sorted
  warnings.push(`more than ${cap} commits selected; kept the newest ${cap}`)
  return sorted.slice(0, cap)
}

/** Runs every selection, unions the commits by sha, newest first, capped. */
async function selectCommits(git: Git, scope: ChangeScope, warnings: string[]): Promise<Commit[]> {
  const selections = await selectionsFor(git, scope, warnings)
  if (!selections.length && !warnings.length) warnings.push('the scope names no commits, branch or dates for git')
  const cap = EVIDENCE_LIMITS.commits
  const bySha = new Map<string, Commit>()
  for (const selection of selections) {
    const args = ['log', LOG_FORMAT, '-n', String(cap + 1), ...selection.options, '--end-of-options', ...selection.revs, '--', ...(scope.paths ?? [])]
    const result = await git(args)
    if (!result.ok) {
      warnings.push(`git log for ${selection.label} failed: ${firstLine(result.err) || 'unknown error'}`)
      continue
    }
    const commits = parseLog(result.out)
    if (!commits.length) warnings.push(`${selection.label} selected no commits`)
    for (const commit of commits) if (!bySha.has(commit.sha)) bySha.set(commit.sha, commit)
  }
  return newestCommits([...bySha.values()], cap, warnings)
}

// --- parsing patches -------------------------------------------------------------------------------

const ESCAPES: Record<string, number> = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11, '"': 34, '\\': 92 }

/** Undoes git's C-style quoting of unusual paths ("a/tab\there"). */
function unquotePath(value: string): string {
  if (!(value.length >= 2 && value.startsWith('"') && value.endsWith('"'))) return value
  const inner = value.slice(1, -1)
  const bytes: number[] = []
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!
    if (ch !== '\\') {
      bytes.push(...Buffer.from(ch, 'utf8'))
      continue
    }
    const next = inner[i + 1] ?? ''
    const octal = /^[0-7]{3}/.exec(inner.slice(i + 1, i + 4))
    if (octal) {
      bytes.push(parseInt(octal[0], 8))
      i += 3
    } else {
      bytes.push(ESCAPES[next] ?? next.charCodeAt(0))
      i += 1
    }
  }
  return Buffer.from(bytes).toString('utf8')
}

function stripPrefix(path: string, prefix: string): string {
  return path.startsWith(prefix) ? path.slice(prefix.length) : path
}

/** The path named by a `diff --git a/P b/P` line when nothing else names it (mode-only, binary, empty). */
function pathFromDiffLine(line: string): string {
  const rest = line.slice('diff --git '.length)
  if (rest.startsWith('"')) {
    const end = rest.indexOf('" ', 1)
    const second = end > 0 ? rest.slice(end + 2) : rest
    return stripPrefix(unquotePath(second), 'b/')
  }
  const half = (rest.length - 5) / 2
  if (Number.isInteger(half) && rest.slice(0, 2) === 'a/' && rest.slice(half + 3, half + 5) === 'b/') return rest.slice(half + 5)
  const at = rest.lastIndexOf(' b/')
  return at >= 0 ? rest.slice(at + 3) : rest
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

function parseHunkHeader(line: string): Hunk | null {
  const m = HUNK_HEADER.exec(line)
  if (!m) return null
  return { oldStart: Number(m[1]), oldLines: m[2] === undefined ? 1 : Number(m[2]), newStart: Number(m[3]), newLines: m[4] === undefined ? 1 : Number(m[4]) }
}

/** Parses one file's section of a patch (from its `diff --git` line to the next). */
function parseFileDiff(lines: string[]): FileDiff {
  let status: FileDiff['status'] = 'M'
  let path = ''
  let oldPath: string | undefined
  let minus = ''
  let plus = ''
  let binary = false
  let additions = 0
  let deletions = 0
  let hunkStart = -1
  let oldLine = 0
  const hunks: Hunk[] = []
  const removed: [number, number][] = []
  const markRemoved = (n: number) => {
    const last = removed[removed.length - 1]
    if (last && last[1] === n - 1) last[1] = n
    else removed.push([n, n])
  }
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!
    if (hunkStart >= 0) {
      const hunk = line.startsWith('@@') ? parseHunkHeader(line) : null
      if (hunk) {
        hunks.push(hunk)
        oldLine = hunk.oldStart
      } else if (line.startsWith('+')) additions++
      else if (line.startsWith('-')) {
        deletions++
        markRemoved(oldLine++)
      } else if (line.startsWith(' ')) oldLine++
      continue
    }
    const hunk = line.startsWith('@@ ') ? parseHunkHeader(line) : null
    if (hunk) {
      hunks.push(hunk)
      hunkStart = i
      oldLine = hunk.oldStart
    } else if (line.startsWith('new file mode')) status = 'A'
    else if (line.startsWith('deleted file mode')) status = 'D'
    else if (line.startsWith('rename from ')) {
      status = 'R'
      oldPath = unquotePath(line.slice('rename from '.length))
    } else if (line.startsWith('rename to ')) path = unquotePath(line.slice('rename to '.length))
    else if (line.startsWith('--- ')) minus = unquotePath(line.slice(4))
    else if (line.startsWith('+++ ')) plus = unquotePath(line.slice(4))
    else if (line.startsWith('Binary files ') || line === 'GIT binary patch') binary = true
  }
  if (!path) {
    if (plus && plus !== '/dev/null') path = stripPrefix(plus, 'b/')
    else if (minus && minus !== '/dev/null') path = stripPrefix(minus, 'a/')
    else path = pathFromDiffLine(lines[0] ?? '')
  }
  const body = hunkStart >= 0 ? lines.slice(hunkStart) : []
  while (body.length && body[body.length - 1] === '') body.pop()
  const patch = binary ? 'Binary file changed' : body.join('\n')
  return { path, ...(oldPath ? { oldPath } : {}), status, additions, deletions, binary, hunks, removed, patch }
}

/** Splits `git log -p --format=%x1e%H` output into each commit's file diffs. */
function parsePatches(out: string): Map<string, FileDiff[]> {
  const byCommit = new Map<string, FileDiff[]>()
  for (const chunk of out.split(RS)) {
    if (!chunk.trim()) continue
    const lines = chunk.split('\n')
    const sha = lines[0]!.trim()
    const files: FileDiff[] = []
    let section: string[] | null = null
    for (const line of lines.slice(1)) {
      if (line.startsWith('diff --git ')) {
        if (section) files.push(parseFileDiff(section))
        section = [line]
      } else if (section) section.push(line)
    }
    if (section) files.push(parseFileDiff(section))
    byCommit.set(sha, files)
  }
  return byCommit
}

/** Fetches the patches of non-merge commits in a few batched git calls. */
async function patchesFor(git: Git, shas: string[], paths: string[], warnings: string[]): Promise<Map<string, FileDiff[]>> {
  const all = new Map<string, FileDiff[]>()
  for (let i = 0; i < shas.length; i += PATCH_BATCH) {
    const batch = shas.slice(i, i + PATCH_BATCH)
    const result = await git([
      'log', '--no-walk=unsorted', '--format=%x1e%H', '-p', '--root', '-M', '--no-ext-diff', '--no-textconv',
      '--src-prefix=a/', '--dst-prefix=b/', '--end-of-options', ...batch, '--', ...paths
    ])
    if (!result.ok) {
      warnings.push(`could not read file changes: ${firstLine(result.err) || 'unknown error'}`)
      continue
    }
    for (const [sha, files] of parsePatches(result.out)) all.set(sha, files)
  }
  return all
}

// --- blame -----------------------------------------------------------------------------------------

type Previous = { sha: string; author: string; at: number; subject: string; lines: number; filename?: string; firstLine: number }

/** Reads `git blame --porcelain`: per original commit, its author, date, subject and line count. */
function parsePorcelain(out: string): Previous[] {
  const bySha = new Map<string, Previous>()
  let current: Previous | null = null
  for (const line of out.split('\n')) {
    if (line.startsWith('\t')) {
      if (current) current.lines++
      continue
    }
    const header = /^([0-9a-f]{40,64}) (\d+) (\d+)(?: \d+)?$/.exec(line)
    if (header) {
      const sha = header[1]!
      current = bySha.get(sha) ?? { sha, author: '', at: 0, subject: '', lines: 0, firstLine: Number(header[2]) }
      current.firstLine = Math.min(current.firstLine, Number(header[2]))
      bySha.set(sha, current)
      continue
    }
    if (!current) continue
    if (line.startsWith('author ')) current.author = line.slice(7)
    else if (line.startsWith('author-time ')) current.at = Number(line.slice(12)) * 1000
    else if (line.startsWith('summary ')) current.subject = line.slice(8)
    else if (line.startsWith('filename ')) current.filename = unquotePath(line.slice(9))
  }
  return [...bySha.values()].sort((a, b) => b.lines - a.lines || b.at - a.at)
}

function shortSha(sha: string): string {
  return sha.slice(0, 7)
}

function isoDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

/** A file whose change replaced earlier lines, so blaming those lines says whose work it changed. */
function blameable(commit: Commit, file: FileDiff): boolean {
  if (commit.parents.length === 0 || file.binary) return false
  if (file.status !== 'M' && file.status !== 'R') return false
  return file.removed.length > 0
}

/** Blames the old lines a file change removed or replaced, at the commit's parent, as one record. */
async function blameRecord(git: Git, repo: string, commit: Commit, file: FileDiff, warnings: string[]): Promise<EvidenceRecord | null> {
  const ranges = file.removed
  const oldPath = file.oldPath ?? file.path
  const result = await git([
    'blame', '--porcelain', ...ranges.flatMap(([start, end]) => ['-L', `${start},${end}`]),
    `${commit.sha}^`, '--', oldPath
  ])
  if (!result.ok) {
    warnings.push(`could not blame ${oldPath} before ${shortSha(commit.sha)}: ${firstLine(result.err) || 'unknown error'}`)
    return null
  }
  const previous = parsePorcelain(result.out)
  const top = previous[0]
  if (!top) return null
  const from = ranges[0]![0]
  const to = ranges[ranges.length - 1]![1]
  const lines = from === to ? `line ${from}` : `lines ${from}–${to}`
  const others = previous.length > 1 ? ` (and ${previous.length - 1} other commit${previous.length > 2 ? 's' : ''})` : ''
  const title = `Before ${shortSha(commit.sha)}, ${lines} of ${oldPath} were last changed by ${top.author} in ${shortSha(top.sha)}${others}`
  const text = previous
    .map(p => `${shortSha(p.sha)} ${p.author} ${isoDay(p.at)} "${p.subject}" (${p.lines} line${p.lines === 1 ? '' : 's'})`)
    .join('\n')
  return {
    id: `git:blame:${commit.sha}:${file.path}`,
    source: 'git',
    kind: 'blame',
    at: commit.at,
    ref: { kind: 'commit', repo, sha: top.sha, path: top.filename ?? oldPath, line: top.firstLine },
    title: capLine(title, EVIDENCE_LIMITS.title),
    text: capText(text, EVIDENCE_LIMITS.text),
    meta: {
      path: oldPath,
      line: from,
      lineEnd: to,
      previous: previous.map(p => ({ sha: p.sha, author: p.author, at: p.at, subject: p.subject, lines: p.lines }))
    }
  }
}

// --- refs ------------------------------------------------------------------------------------------

type RefType = 'branch' | 'tag' | 'remote'

function refType(refname: string): RefType {
  if (refname.startsWith('refs/tags/')) return 'tag'
  if (refname.startsWith('refs/remotes/')) return 'remote'
  return 'branch'
}

/** Branches, tags and remote branches whose target is one of the collected commits. */
async function refRecords(git: Git, repo: string, commits: Map<string, Commit>, warnings: string[]): Promise<{ records: EvidenceRecord[]; links: EvidenceLink[] }> {
  const records: EvidenceRecord[] = []
  const links: EvidenceLink[] = []
  const result = await git([
    'for-each-ref', '--format=%(refname)%1f%(refname:short)%1f%(objectname)%1f%(*objectname)%1f%(symref)',
    'refs/heads', 'refs/tags', 'refs/remotes'
  ])
  if (!result.ok) {
    warnings.push(`could not list branches and tags: ${firstLine(result.err) || 'unknown error'}`)
    return { records, links }
  }
  for (const line of result.out.split('\n')) {
    if (!line.trim()) continue
    const [refname = '', short = '', object = '', peeled = '', symref = ''] = line.split(FS)
    if (symref) continue
    const sha = peeled || object
    const commit = commits.get(sha)
    if (!commit) continue
    const id = `git:ref:${refname}`
    records.push({
      id,
      source: 'git',
      kind: 'ref',
      at: commit.at,
      ref: { kind: 'ref', repo, name: refname, sha },
      title: capLine(short || refname, EVIDENCE_LIMITS.title),
      text: `${refname} points at ${shortSha(sha)} ${commit.subject}`,
      meta: { sha, type: refType(refname) }
    })
    links.push({ from: id, to: `git:commit:${sha}`, why: 'mentions' })
  }
  return { records, links }
}

// --- records ---------------------------------------------------------------------------------------

function commitRecord(repo: string, commit: Commit, files: FileDiff[]): EvidenceRecord {
  return {
    id: `git:commit:${commit.sha}`,
    source: 'git',
    kind: 'commit',
    at: commit.at,
    ref: { kind: 'commit', repo, sha: commit.sha },
    title: capLine(commit.subject, EVIDENCE_LIMITS.title),
    text: capText(commit.body, EVIDENCE_LIMITS.text),
    meta: {
      sha: commit.sha,
      short: shortSha(commit.sha),
      parents: commit.parents,
      author: commit.author,
      email: commit.email,
      committedAt: new Date(commit.committedMs).toISOString(),
      merge: commit.parents.length > 1,
      files: files.length,
      additions: files.reduce((sum, file) => sum + file.additions, 0),
      deletions: files.reduce((sum, file) => sum + file.deletions, 0)
    }
  }
}

function fileRecord(repo: string, commit: Commit, file: FileDiff): EvidenceRecord {
  const first = file.hunks[0]
  const last = file.hunks[file.hunks.length - 1]
  const lines: { line?: number; lineEnd?: number } = {}
  if (first && last && first.newStart > 0) {
    lines.line = first.newStart
    lines.lineEnd = Math.max(first.newStart, last.newStart + last.newLines - 1)
  }
  return {
    id: `git:file:${commit.sha}:${file.path}`,
    source: 'git',
    kind: 'file_change',
    at: commit.at,
    ref: { kind: 'commit', repo, sha: commit.sha, path: file.path, ...lines },
    title: capLine(`${file.status} ${file.path}`, EVIDENCE_LIMITS.title),
    text: capText(file.patch, EVIDENCE_LIMITS.patchPerFile),
    meta: {
      sha: commit.sha,
      path: file.path,
      ...(file.oldPath ? { oldPath: file.oldPath } : {}),
      status: file.status,
      additions: file.additions,
      deletions: file.deletions,
      binary: file.binary,
      hunks: file.hunks
    }
  }
}

async function collect(input: GitInput): Promise<Collected> {
  const records: EvidenceRecord[] = []
  const links: EvidenceLink[] = []
  const warnings: string[] = []
  const git = gitIn(input.repo, input.run ?? runCommand)

  const probe = await git(['rev-parse', '--git-dir'])
  if (!probe.ok) {
    warnings.push(`${input.repo} is not a git repository${probe.err ? ` (${firstLine(probe.err)})` : ''}`)
    return { records, links, warnings }
  }

  const commits = await selectCommits(git, input.scope, warnings)
  const plain = commits.filter(commit => commit.parents.length <= 1).map(commit => commit.sha)
  const patches = await patchesFor(git, plain, input.scope.paths ?? [], warnings)
  const toBlame: { commit: Commit; file: FileDiff }[] = []

  for (const commit of commits) {
    const files = commit.parents.length > 1 ? [] : patches.get(commit.sha) ?? []
    records.push(commitRecord(input.repo, commit, files))
    if (files.length > EVIDENCE_LIMITS.filesPerCommit) {
      warnings.push(`commit ${shortSha(commit.sha)} changed ${files.length} files; kept the first ${EVIDENCE_LIMITS.filesPerCommit}`)
    }
    for (const file of files.slice(0, EVIDENCE_LIMITS.filesPerCommit)) {
      const record = fileRecord(input.repo, commit, file)
      records.push(record)
      links.push({ from: `git:commit:${commit.sha}`, to: record.id, why: 'contains' })
      if (blameable(commit, file)) toBlame.push({ commit, file })
    }
  }

  if (input.blame ?? true) {
    if (toBlame.length > EVIDENCE_LIMITS.blameFiles) {
      warnings.push(`${toBlame.length} modified files could be blamed; blamed the first ${EVIDENCE_LIMITS.blameFiles}`)
    }
    for (const { commit, file } of toBlame.slice(0, EVIDENCE_LIMITS.blameFiles)) {
      const record = await blameRecord(git, input.repo, commit, file, warnings)
      if (!record) continue
      records.push(record)
      links.push({ from: record.id, to: `git:file:${commit.sha}:${file.path}`, why: 'touches' })
    }
  }

  if (commits.length) {
    const refs = await refRecords(git, input.repo, new Map(commits.map(commit => [commit.sha, commit])), warnings)
    records.push(...refs.records)
    links.push(...refs.links)
  }
  return { records, links, warnings }
}

export const gitAdapter: Adapter<GitInput> = { source: 'git', collect }

// --- helpers other modules use -------------------------------------------------------------------

const GITHUB_REMOTE =
  /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|(?:ssh:\/\/)?(?:[^@/]+@)?(?:ssh\.)?github\.com[:/](?:\d+\/)?)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/

/** "owner/name" from a GitHub remote URL (https or ssh), else null. */
export function parseGithubRemote(url: string): string | null {
  const m = GITHUB_REMOTE.exec(url.trim())
  return m ? `${m[1]}/${m[2]}` : null
}

/** "owner/name" of the repo's origin remote when it is on GitHub, else null. */
export async function githubRepoOf(repo: string, run: CommandRunner = runCommand): Promise<string | null> {
  const result = await gitIn(repo, run)(['remote', 'get-url', 'origin'])
  return result.ok ? parseGithubRemote(result.out) : null
}

/** A GitHub commit URL, or a blob URL at that sha with an optional #L10-L20 anchor. */
export function githubUrl(ghRepo: string, sha: string, path?: string, line?: number, lineEnd?: number): string {
  const base = `https://github.com/${ghRepo}`
  if (!path) return `${base}/commit/${sha}`
  const encoded = path.split('/').map(encodeURIComponent).join('/')
  const anchor = line ? `#L${line}${lineEnd && lineEnd !== line ? `-L${lineEnd}` : ''}` : ''
  return `${base}/blob/${sha}/${encoded}${anchor}`
}

/** The commits that touched a file, newest first, following renames. Empty when git can't say. */
export async function fileHistory(
  repo: string,
  path: string,
  run: CommandRunner = runCommand,
  limit = 20
): Promise<{ sha: string; at: number; author: string; subject: string }[]> {
  const result = await gitIn(repo, run)(['log', '--follow', '-n', String(limit), '--format=%x1e%H%x1f%at%x1f%an%x1f%s', '--', path])
  if (!result.ok) return []
  return result.out
    .split(RS)
    .filter(record => record.trim())
    .map(record => {
      const [sha = '', at = '0', author = '', subject = ''] = record.trim().split(FS)
      return { sha, at: Number(at) * 1000, author, subject }
    })
}

/** A commit's patch (optionally for one path), capped at 200KB. Empty when git can't say. */
export async function diffOf(repo: string, sha: string, path?: string, run: CommandRunner = runCommand): Promise<string> {
  if (looksLikeOption(sha)) return ''
  const args = ['show', '--format=', '-p', '-M', '--no-ext-diff', '--no-textconv', '--end-of-options', sha, ...(path ? ['--', path] : [])]
  const result = await gitIn(repo, run)(args)
  if (!result.ok) return ''
  return capText(result.out.replace(/^\n+/, ''), DIFF_CAP)
}
