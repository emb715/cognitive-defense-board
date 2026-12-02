/**
 * GitHub adapter: the pull requests behind a change, with their reviews, comments, checks and the
 * issues they close. Read-only: it only runs `gh auth status`, `gh repo view`, `gh pr list`,
 * `gh pr view`, `gh issue view` and `gh api` GET requests.
 *
 * Record ids (other modules link to them):
 *   pr              gh:pr:<owner/name>#<n>
 *   pr_comment      gh:comment:<url or id>  (conversation)  |  gh:review-comment:<id>  (review, with path:line)
 *   review          gh:review:<owner/name>#<n>:<id or index>
 *
 * Review comments carry `meta.thread`, the id of their thread's first collected comment, and a reply
 * links to the comment it answers (`answers`) when that comment was collected too. Review verdicts
 * cite their `#pullrequestreview-<id>` anchor, read from the REST reviews list.
 *   check           gh:check:<owner/name>#<n>:<name>  (a repeated name gets #2, #3...)
 *   issue           gh:issue:<owner/name>#<n>
 */
import { runCommand } from './run.ts'
import { EVIDENCE_LIMITS, type Adapter, type ChangeScope, type Collected, type CommandRunner, type EvidenceRecord } from './types.ts'

export type GithubInput = {
  /** Local repo path, the cwd for gh. */
  repo: string
  /** owner/name; when absent, `gh repo view --json nameWithOwner` in `repo`. */
  ghRepo?: string
  scope: ChangeScope
  /** Full SHAs already collected by git, to find the PRs that contain them. */
  shas?: string[]
  run?: CommandRunner
}

const MAX_SHA_LOOKUPS = 40
const MAX_ISSUES_PER_PR = 10
const MAX_FILES_PER_PR = 300
const DIFF_HUNK_LINES = 12
const GH_TIMEOUT_MS = 120_000
const PR_FIELDS = [
  'number', 'title', 'body', 'url', 'author', 'createdAt', 'mergedAt', 'closedAt', 'state', 'headRefName', 'baseRefName',
  'commits', 'files', 'reviews', 'comments', 'closingIssuesReferences', 'statusCheckRollup', 'labels', 'additions', 'deletions'
].join(',')

type Result = { code: number; stdout: string; stderr: string }
type Gh = (args: readonly string[]) => Promise<Result>
type Login = { login?: string } | null | undefined

type GhComment = { id?: string; url?: string; author?: Login; body?: string; createdAt?: string }
type GhReview = { id?: string | number; author?: Login; state?: string; body?: string; submittedAt?: string }
type GhCheck = {
  __typename?: string
  name?: string; status?: string; conclusion?: string; detailsUrl?: string; startedAt?: string; completedAt?: string; workflowName?: string
  context?: string; state?: string; targetUrl?: string; createdAt?: string
}
type GhIssueRef = { number?: number; url?: string; repository?: { name?: string; owner?: { login?: string } } }
type GhPr = {
  number: number; title?: string; body?: string | null; url?: string; author?: Login
  createdAt?: string; mergedAt?: string | null; closedAt?: string | null; state?: string
  headRefName?: string; baseRefName?: string
  commits?: { oid?: string }[]; files?: { path?: string }[]; reviews?: GhReview[]; comments?: GhComment[]
  closingIssuesReferences?: GhIssueRef[]; statusCheckRollup?: GhCheck[]; labels?: { name?: string }[]
  additions?: number; deletions?: number
}
type GhReviewComment = {
  id?: number; html_url?: string; path?: string; line?: number | null; original_line?: number | null
  diff_hunk?: string; body?: string; user?: Login; created_at?: string; commit_id?: string; in_reply_to_id?: number
}
type GhRestReview = { id?: number; node_id?: string; html_url?: string; state?: string; user?: Login; submitted_at?: string }
type GhIssue = { number?: number; title?: string; body?: string | null; url?: string; createdAt?: string; comments?: unknown[] }

/** Per-collect state: the issues already fetched, so two PRs closing one issue fetch it once. */
type Ctx = { gh: Gh; repo: string; out: Collected; issues: Map<string, boolean> }

export const githubAdapter: Adapter<GithubInput> = { source: 'github', collect }

/** claude.ai session links (code or chat) in a PR body, deduped, in order of appearance. */
export function sessionLinksIn(text: string): string[] {
  const found = text.match(/https:\/\/claude\.ai\/(?:code|chat)\/[^\s<>()[\]"'`]+/g) ?? []
  return [...new Set(found.map(link => link.replace(/[.,;:!?*_]+$/, '')))]
}

async function collect(input: GithubInput): Promise<Collected> {
  const out: Collected = { records: [], links: [], warnings: [] }
  const run = input.run ?? runCommand
  const raw: Gh = args => run(['gh', ...args], { cwd: input.repo, timeoutMs: GH_TIMEOUT_MS })
  if (!(await ghReady(raw, out.warnings))) return out
  const gh = safe(raw)
  const repo = await resolveRepo(gh, input.ghRepo, input.repo, out.warnings)
  if (!repo) return out
  const ctx: Ctx = { gh, repo, out, issues: new Map() }
  const numbers = await selectPrs(ctx, input)
  for (const n of numbers) await collectPr(ctx, n)
  return out
}

/** gh must be installed and signed in; otherwise say so and collect nothing. */
async function ghReady(gh: Gh, warnings: string[]): Promise<boolean> {
  try {
    const res = await gh(['auth', 'status'])
    if (res.code === 0) return true
    warnings.push(`gh is not signed in (gh auth status failed), so GitHub evidence was skipped: ${firstLine(res.stderr || res.stdout)}`)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    warnings.push(code === 'ENOENT' ? 'gh (GitHub CLI) is not installed, so GitHub evidence was skipped' : `could not run gh: ${(error as Error).message}`)
  }
  return false
}

/** After the readiness check, a runner rejection (a crash, a kill) is just a failed command. */
function safe(gh: Gh): Gh {
  return async args => {
    try {
      return await gh(args)
    } catch (error) {
      return { code: -1, stdout: '', stderr: (error as Error).message }
    }
  }
}

async function resolveRepo(gh: Gh, given: string | undefined, local: string, warnings: string[]): Promise<string | undefined> {
  if (given !== undefined) {
    if (isRepoName(given)) return given
    warnings.push(`"${given}" is not an owner/name GitHub repository`)
    return undefined
  }
  const res = await gh(['repo', 'view', '--json', 'nameWithOwner'])
  const name = res.code === 0 ? parseJson<{ nameWithOwner?: string }>(res.stdout)?.nameWithOwner : undefined
  if (name && isRepoName(name)) return name
  warnings.push(`no GitHub repository found for ${local}: ${firstLine(res.stderr) || 'gh repo view gave no name'}`)
  return undefined
}

// --- which PRs ---------------------------------------------------------------------------------

/** Union of the scope's PRs, its branch's PRs and PRs merged in its dates; SHAs only as a fallback. */
async function selectPrs(ctx: Ctx, input: GithubInput): Promise<number[]> {
  const { scope } = input
  const found = new Set<number>()
  for (const n of scope.prs ?? []) if (Number.isInteger(n) && n > 0) found.add(n)
  if (scope.branch?.name) {
    const args = ['pr', 'list', '--repo', ctx.repo, `--head=${scope.branch.name}`, '--state', 'all', '--limit', String(EVIDENCE_LIMITS.prs + 1), '--json', 'number']
    for (const n of await listNumbers(ctx, args, `PRs for branch ${scope.branch.name}`)) found.add(n)
  }
  const query = mergedQuery(scope.since, scope.until)
  if (query) {
    const args = ['pr', 'list', '--repo', ctx.repo, '--state', 'merged', `--search=${query}`, '--limit', String(EVIDENCE_LIMITS.prs + 1), '--json', 'number']
    for (const n of await listNumbers(ctx, args, `PRs ${query}`)) found.add(n)
  }
  if (found.size === 0 && input.shas?.length) for (const n of await prsForShas(ctx, input.shas)) found.add(n)
  return capPrs(ctx, [...found])
}

/** GitHub search syntax for a merge-date range: a..b, >=a or <=b. */
function mergedQuery(since?: string, until?: string): string | undefined {
  if (since && until) return `merged:${since}..${until}`
  if (since) return `merged:>=${since}`
  if (until) return `merged:<=${until}`
  return undefined
}

async function listNumbers(ctx: Ctx, args: string[], what: string): Promise<number[]> {
  const res = await ctx.gh(args)
  const list = res.code === 0 ? parseJson<{ number?: number }[]>(res.stdout) : undefined
  if (!Array.isArray(list)) {
    ctx.out.warnings.push(`could not list ${what}: ${firstLine(res.stderr) || 'unreadable output'}`)
    return []
  }
  return list.map(item => item.number).filter(isPositiveInt)
}

async function prsForShas(ctx: Ctx, shas: string[]): Promise<number[]> {
  const valid = [...new Set(shas.filter(sha => /^[0-9a-f]{7,64}$/i.test(sha)))]
  const looked = valid.slice(0, MAX_SHA_LOOKUPS)
  if (valid.length > looked.length) ctx.out.warnings.push(`looked up PRs for ${looked.length} of ${valid.length} commits`)
  const found = new Set<number>()
  let failed = 0
  for (const sha of looked) {
    const res = await ctx.gh(['api', `repos/${ctx.repo}/commits/${sha}/pulls`])
    const list = res.code === 0 ? parsePages<{ number?: number }>(res.stdout) : undefined
    if (!list) failed++
    for (const n of (list ?? []).map(pr => pr.number).filter(isPositiveInt)) found.add(n)
  }
  if (failed) ctx.out.warnings.push(`could not look up PRs for ${failed} of ${looked.length} commits`)
  return [...found]
}

function capPrs(ctx: Ctx, numbers: number[]): number[] {
  if (numbers.length <= EVIDENCE_LIMITS.prs) return numbers
  ctx.out.warnings.push(`found ${numbers.length} PRs; collected the first ${EVIDENCE_LIMITS.prs}`)
  return numbers.slice(0, EVIDENCE_LIMITS.prs)
}

// --- one PR ------------------------------------------------------------------------------------

async function collectPr(ctx: Ctx, n: number): Promise<void> {
  const res = await ctx.gh(['pr', 'view', String(n), '--repo', ctx.repo, '--json', PR_FIELDS])
  const pr = res.code === 0 ? parseJson<GhPr>(res.stdout) : undefined
  if (!pr || typeof pr !== 'object') {
    ctx.out.warnings.push(`PR #${n} in ${ctx.repo} could not be read: ${firstLine(res.stderr) || 'unreadable output'}`)
    return
  }
  const prRec = prRecord(ctx.repo, n, pr)
  ctx.out.records.push(prRec)
  for (const oid of prRec.meta.commits as string[]) ctx.out.links.push({ from: prRec.id, to: `git:commit:${oid}`, why: 'contains' })
  const children = [
    ...(await commentRecords(ctx, n, pr, prRec)),
    ...(await reviewRecords(ctx, n, pr, prRec)),
    ...checkRecords(ctx.repo, n, pr, prRec)
  ]
  for (const rec of children) {
    ctx.out.records.push(rec)
    ctx.out.links.push({ from: rec.id, to: prRec.id, why: 'answers' })
  }
  await collectIssues(ctx, n, pr, prRec.id)
}

function prRecord(repo: string, n: number, pr: GhPr): EvidenceRecord {
  const body = pr.body ?? ''
  const url = pr.url ?? `https://github.com/${repo}/pull/${n}`
  return {
    id: `gh:pr:${repo}#${n}`,
    source: 'github',
    kind: 'pr',
    at: ms(pr.mergedAt) ?? ms(pr.closedAt) ?? ms(pr.createdAt) ?? 0,
    ref: { kind: 'github', url, repo, number: n },
    title: cap(`#${n} ${pr.title ?? ''}`, EVIDENCE_LIMITS.title),
    text: cap(body, EVIDENCE_LIMITS.text),
    meta: {
      number: n,
      state: pr.state ?? null,
      author: login(pr.author),
      head: pr.headRefName ?? null,
      base: pr.baseRefName ?? null,
      createdAt: pr.createdAt ?? null,
      mergedAt: ms(pr.mergedAt) ? pr.mergedAt : null,
      labels: (pr.labels ?? []).map(label => label.name).filter(isString),
      additions: pr.additions ?? null,
      deletions: pr.deletions ?? null,
      files: (pr.files ?? []).map(file => file.path).filter(isString).slice(0, MAX_FILES_PER_PR),
      sessionLinks: sessionLinksIn(body),
      commits: (pr.commits ?? []).map(commit => commit.oid).filter(isString)
    }
  }
}

/** Conversation and review comments together, oldest first, capped per PR. */
async function commentRecords(ctx: Ctx, n: number, pr: GhPr, prRec: EvidenceRecord): Promise<EvidenceRecord[]> {
  const url = (prRec.ref as { url: string }).url
  const conversation = (pr.comments ?? []).map(c => conversationRecord(ctx.repo, n, url, c, prRec.at))
  const review = (await fetchReviewComments(ctx, n)).map(c => reviewCommentRecord(ctx.repo, n, url, c, prRec.at))
  const all = [...conversation, ...review].sort((a, b) => a.at - b.at)
  let kept = all
  if (all.length > EVIDENCE_LIMITS.commentsPerPr) {
    ctx.out.warnings.push(`PR #${n}: kept ${EVIDENCE_LIMITS.commentsPerPr} of ${all.length} comments`)
    kept = all.slice(0, EVIDENCE_LIMITS.commentsPerPr)
  }
  threadReviewComments(ctx, kept)
  return kept
}

/**
 * Link each review-comment reply to the comment it answers and set `meta.thread` to the first comment
 * of its thread, following in_reply_to_id through the collected comments only: a reply whose parent
 * was not collected starts its own thread.
 */
function threadReviewComments(ctx: Ctx, records: EvidenceRecord[]): void {
  const byId = new Map(records.filter(rec => rec.id.startsWith('gh:review-comment:')).map(rec => [rec.id, rec]))
  const parentOf = (rec: EvidenceRecord): EvidenceRecord | undefined => {
    const parent = rec.meta.inReplyTo
    return isPositiveInt(parent) ? byId.get(`gh:review-comment:${parent}`) : undefined
  }
  for (const rec of byId.values()) {
    const parent = parentOf(rec)
    if (parent && parent !== rec) ctx.out.links.push({ from: rec.id, to: parent.id, why: 'answers' })
    let root = rec
    const seen = new Set([rec])
    for (let up = parentOf(root); up && !seen.has(up); up = parentOf(root)) {
      seen.add(up)
      root = up
    }
    rec.meta.thread = root.id
  }
}

async function fetchReviewComments(ctx: Ctx, n: number): Promise<GhReviewComment[]> {
  const res = await ctx.gh(['api', '--paginate', `repos/${ctx.repo}/pulls/${n}/comments`])
  const list = res.code === 0 ? parsePages<GhReviewComment>(res.stdout) : undefined
  if (list) return list
  ctx.out.warnings.push(`PR #${n}: review comments could not be read: ${firstLine(res.stderr) || 'unreadable output'}`)
  return []
}

function conversationRecord(repo: string, n: number, prUrl: string, c: GhComment, fallbackAt: number): EvidenceRecord {
  const author = login(c.author)
  return {
    id: `gh:comment:${c.url ?? c.id ?? `${repo}#${n}:${c.createdAt}`}`,
    source: 'github',
    kind: 'pr_comment',
    at: ms(c.createdAt) ?? fallbackAt,
    ref: { kind: 'github', url: c.url ?? prUrl, repo, number: n },
    title: cap(`${author} on #${n}`, EVIDENCE_LIMITS.title),
    text: cap(c.body ?? '', EVIDENCE_LIMITS.text),
    meta: { author, kind: 'conversation' }
  }
}

function reviewCommentRecord(repo: string, n: number, prUrl: string, c: GhReviewComment, fallbackAt: number): EvidenceRecord {
  const author = login(c.user)
  const line = c.line ?? c.original_line ?? undefined
  const path = c.path ?? ''
  return {
    id: `gh:review-comment:${c.id}`,
    source: 'github',
    kind: 'pr_comment',
    at: ms(c.created_at) ?? fallbackAt,
    ref: { kind: 'github', url: c.html_url ?? prUrl, repo, number: n, ...(path ? { path } : {}), ...(line !== undefined ? { line } : {}) },
    title: cap(`${author} on ${path}:${line ?? '?'}`, EVIDENCE_LIMITS.title),
    text: cap(c.body ?? '', EVIDENCE_LIMITS.text),
    meta: {
      author,
      kind: 'review',
      path: c.path ?? null,
      line: c.line ?? null,
      originalLine: c.original_line ?? null,
      commit: c.commit_id ?? null,
      inReplyTo: c.in_reply_to_id ?? null,
      diffHunk: lastLines(c.diff_hunk ?? '', DIFF_HUNK_LINES)
    }
  }
}

/** Review verdicts; a bare COMMENTED review is only the wrapper of its line comments, so it is skipped. */
async function reviewRecords(ctx: Ctx, n: number, pr: GhPr, prRec: EvidenceRecord): Promise<EvidenceRecord[]> {
  const { repo } = ctx
  const prUrl = (prRec.ref as { url: string }).url
  const verdicts = (pr.reviews ?? []).map((review, index) => ({ review, index })).filter(({ review }) => review.state !== 'COMMENTED' || (review.body ?? '').trim())
  if (verdicts.length === 0) return []
  const rest = await fetchRestReviews(ctx, n)
  const used = new Set<GhRestReview>()
  return verdicts.map(({ review, index }) => {
    const body = review.body ?? ''
    const author = login(review.author)
    const state = review.state ?? 'REVIEWED'
    const match = matchRestReview(review, rest, used)
    if (match) used.add(match)
    // gh gives GraphQL node ids (PRR_...); only the numeric database id from REST makes a working anchor.
    const numeric = isPositiveInt(match?.id) ? match.id : /^\d+$/.test(String(review.id ?? '')) ? review.id : undefined
    const url = match?.html_url || (numeric !== undefined ? `${prUrl}#pullrequestreview-${numeric}` : prUrl)
    return {
      id: `gh:review:${repo}#${n}:${review.id ?? index}`,
      source: 'github',
      kind: 'review',
      at: ms(review.submittedAt) ?? prRec.at,
      ref: { kind: 'github', url, repo, number: n },
      title: cap(`${author} ${state} #${n}`, EVIDENCE_LIMITS.title),
      text: cap(body, EVIDENCE_LIMITS.text),
      meta: { author, state }
    } satisfies EvidenceRecord
  })
}

/** The PR's reviews from REST, for their numeric ids and html_url; one warning and none on failure. */
async function fetchRestReviews(ctx: Ctx, n: number): Promise<GhRestReview[]> {
  const res = await ctx.gh(['api', '--paginate', `repos/${ctx.repo}/pulls/${n}/reviews`])
  const list = res.code === 0 ? parsePages<GhRestReview>(res.stdout) : undefined
  if (list) return list.filter(item => item && typeof item === 'object')
  ctx.out.warnings.push(`PR #${n}: review links could not be read, so reviews cite the PR page: ${firstLine(res.stderr) || 'unreadable output'}`)
  return []
}

/** The REST review for a `gh pr view` review: same node id (or numeric id), else same author and submit time. */
function matchRestReview(review: GhReview, rest: GhRestReview[], used: Set<GhRestReview>): GhRestReview | undefined {
  const free = rest.filter(item => !used.has(item))
  const id = review.id !== undefined ? String(review.id) : undefined
  const byId = id ? free.find(item => item.node_id === id || (item.id !== undefined && String(item.id) === id)) : undefined
  if (byId) return byId
  const at = ms(review.submittedAt)
  if (at === undefined) return undefined
  const author = login(review.author)
  return free.find(item => login(item.user) === author && ms(item.submitted_at) === at)
}

/** One record per status check; CheckRun and StatusContext are read into one shape. */
function checkRecords(repo: string, n: number, pr: GhPr, prRec: EvidenceRecord): EvidenceRecord[] {
  const prUrl = (prRec.ref as { url: string }).url
  const seen = new Map<string, number>()
  return (pr.statusCheckRollup ?? []).map(check => {
    const c = normalizeCheck(check)
    const count = (seen.get(c.name) ?? 0) + 1
    seen.set(c.name, count)
    return {
      id: `gh:check:${repo}#${n}:${c.name}${count > 1 ? `#${count}` : ''}`,
      source: 'github',
      kind: 'check',
      at: ms(c.completedAt) ?? ms(c.startedAt) ?? prRec.at,
      ref: { kind: 'github', url: c.url ?? prUrl, repo, number: n },
      title: cap(`${c.name}: ${c.conclusion ?? c.status ?? 'unknown'}`, EVIDENCE_LIMITS.title),
      text: '',
      meta: { name: c.name, status: c.status ?? null, conclusion: c.conclusion ?? null, workflow: c.workflow ?? null }
    } satisfies EvidenceRecord
  })
}

function normalizeCheck(check: GhCheck) {
  if (check.__typename === 'StatusContext' || (check.context !== undefined && check.name === undefined)) {
    const pending = check.state === 'PENDING' || check.state === 'EXPECTED'
    return {
      name: check.context ?? 'status',
      status: pending ? check.state : 'COMPLETED',
      conclusion: pending ? undefined : check.state,
      url: check.targetUrl || undefined,
      startedAt: check.createdAt,
      completedAt: pending ? undefined : check.createdAt,
      workflow: undefined
    }
  }
  return {
    name: check.name ?? 'check',
    status: check.status,
    conclusion: check.conclusion || undefined,
    url: check.detailsUrl || undefined,
    startedAt: check.startedAt,
    completedAt: check.completedAt,
    workflow: check.workflowName || undefined
  }
}

/** Fetch up to 10 closing issues (each once per collect) and link the PR to them. */
async function collectIssues(ctx: Ctx, n: number, pr: GhPr, prId: string): Promise<void> {
  const refs = (pr.closingIssuesReferences ?? []).filter(ref => isPositiveInt(ref.number))
  if (refs.length > MAX_ISSUES_PER_PR) ctx.out.warnings.push(`PR #${n}: read ${MAX_ISSUES_PER_PR} of ${refs.length} closing issues`)
  for (const ref of refs.slice(0, MAX_ISSUES_PER_PR)) {
    const owner = ref.repository?.owner?.login
    const name = ref.repository?.name
    const repo = owner && name && isRepoName(`${owner}/${name}`) ? `${owner}/${name}` : ctx.repo
    const id = `gh:issue:${repo}#${ref.number}`
    if (!ctx.issues.has(id)) ctx.issues.set(id, await collectIssue(ctx, repo, ref.number!, id))
    if (ctx.issues.get(id)) ctx.out.links.push({ from: prId, to: id, why: 'closes' })
  }
}

async function collectIssue(ctx: Ctx, repo: string, n: number, id: string): Promise<boolean> {
  const res = await ctx.gh(['issue', 'view', String(n), '--repo', repo, '--json', 'number,title,body,url,createdAt,comments'])
  const issue = res.code === 0 ? parseJson<GhIssue>(res.stdout) : undefined
  if (!issue || typeof issue !== 'object') {
    ctx.out.warnings.push(`issue #${n} in ${repo} could not be read: ${firstLine(res.stderr) || 'unreadable output'}`)
    return false
  }
  ctx.out.records.push({
    id,
    source: 'github',
    kind: 'issue',
    at: ms(issue.createdAt) ?? 0,
    ref: { kind: 'github', url: issue.url ?? `https://github.com/${repo}/issues/${n}`, repo, number: n },
    title: cap(`#${n} ${issue.title ?? ''}`, EVIDENCE_LIMITS.title),
    text: cap(issue.body ?? '', EVIDENCE_LIMITS.text),
    meta: { number: n, comments: Array.isArray(issue.comments) ? issue.comments.length : 0 }
  })
  return true
}

// --- small helpers -----------------------------------------------------------------------------

function parseJson<T>(text: string): T | undefined {
  try {
    return JSON.parse(text) as T
  } catch {
    return undefined
  }
}

/** `gh api --paginate` output: one merged array, a slurped array of pages, or pages back to back. */
function parsePages<T>(text: string): T[] | undefined {
  const parsed = parseJson<unknown>(text.trim() || '[]') ?? parseJson<unknown>(text.replace(/\]\s*\[/g, ','))
  if (!Array.isArray(parsed)) return undefined
  return (parsed.every(Array.isArray) && parsed.length > 0 ? parsed.flat() : parsed) as T[]
}

/** ms since epoch, or undefined for missing values and Go's zero time (0001-01-01). */
function ms(iso: string | null | undefined): number | undefined {
  if (!iso) return undefined
  const t = Date.parse(iso)
  return Number.isFinite(t) && t > 0 ? t : undefined
}

function cap(text: string, max: number): string {
  return text.length > max ? text.slice(0, max - 1) + '…' : text
}

function lastLines(text: string, count: number): string {
  return text.split('\n').slice(-count).join('\n')
}

function firstLine(text: string): string {
  return text.trim().split('\n')[0] ?? ''
}

function login(who: Login): string {
  return who?.login || 'ghost'
}

function isRepoName(name: string): boolean {
  return /^[\w.-]+\/[\w.-]+$/.test(name)
}

function isString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isPositiveInt(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) > 0
}
