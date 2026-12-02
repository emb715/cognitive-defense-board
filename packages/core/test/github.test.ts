import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { githubAdapter, sessionLinksIn, type GithubInput } from '../src/evidence/github.ts'
import { EVIDENCE_LIMITS, type CommandRunner, type EvidenceRecord } from '../src/evidence/types.ts'

const REPO = 'acme/widgets'
const PR_FIELDS = 'number,title,body,url,author,createdAt,mergedAt,closedAt,state,headRefName,baseRefName,commits,files,reviews,comments,closingIssuesReferences,statusCheckRollup,labels,additions,deletions'
const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)
const THREAD = 'https://claude.ai/code/project/chan_01ABC?thread=cmsg_01XYZ'

type Reply = { code?: number; stdout?: string; stderr?: string } | Error | ((argv: readonly string[]) => Reply)

/** Every argv any fake runner saw, for the read-only check at the end. */
const allCalls: string[][] = []

/** A CommandRunner that answers from a table keyed on the argv joined by spaces. */
function fakeRunner(table: Record<string, Reply>, fallback?: (argv: readonly string[]) => Reply) {
  const calls: string[][] = []
  const run: CommandRunner = async argv => {
    calls.push([...argv])
    allCalls.push([...argv])
    let reply: Reply | undefined = table[argv.join(' ')] ?? fallback?.(argv)
    while (typeof reply === 'function') reply = reply(argv)
    if (reply instanceof Error) throw reply
    if (!reply) return { code: 1, stdout: '', stderr: `unexpected command: ${argv.join(' ')}` }
    return { code: reply.code ?? 0, stdout: reply.stdout ?? '', stderr: reply.stderr ?? '' }
  }
  return { run, calls }
}

const json = (value: unknown): Reply => ({ stdout: JSON.stringify(value) })
const notFound: Reply = { code: 1, stderr: 'GraphQL: Could not resolve to a PullRequest with the number of 14. (repository.pullRequest)' }
const viewKey = (n: number, repo = REPO) => `gh pr view ${n} --repo ${repo} --json ${PR_FIELDS}`
const commentsKey = (n: number) => `gh api --paginate repos/${REPO}/pulls/${n}/comments`
const reviewsKey = (n: number) => `gh api --paginate repos/${REPO}/pulls/${n}/reviews`

const pr12 = {
  number: 12,
  title: 'Add widget resizing',
  body: `<!-- generated -->\n_Requested by **Ana** · [project thread](${THREAD})_\n\nResizes widgets. Closes #7.`,
  url: `https://github.com/${REPO}/pull/12`,
  author: { login: 'ana' },
  createdAt: '2026-11-20T10:00:00Z',
  mergedAt: '2026-11-21T12:00:00Z',
  closedAt: '2026-11-21T12:00:00Z',
  state: 'MERGED',
  headRefName: 'feat/resize',
  baseRefName: 'main',
  commits: [
    { oid: SHA_A, messageHeadline: 'resize: add handles', authoredDate: '2026-11-20T09:00:00Z' },
    { oid: SHA_B, messageHeadline: 'resize: tests', authoredDate: '2026-11-20T09:30:00Z' }
  ],
  files: [{ path: 'src/resize.ts', additions: 40, deletions: 2 }, { path: 'test/resize.test.ts', additions: 20, deletions: 0 }],
  reviews: [
    { id: 'PRR_kwDOAAA1', author: { login: 'bo' }, state: 'CHANGES_REQUESTED', body: 'Handle the zero-width case.', submittedAt: '2026-11-20T11:00:00Z' },
    { id: 'PRR_kwDOAAA2', author: { login: 'bo' }, state: 'COMMENTED', body: '', submittedAt: '2026-11-20T11:01:00Z' },
    { id: 'PRR_kwDOAAA3', author: { login: 'bo' }, state: 'APPROVED', body: 'LGTM', submittedAt: '2026-11-21T11:00:00Z' }
  ],
  comments: [
    { id: 'IC_kwDOAAA9', url: `https://github.com/${REPO}/pull/12#issuecomment-901`, author: { login: 'cy' }, body: 'Does this cover touch?', createdAt: '2026-11-20T10:30:00Z' }
  ],
  closingIssuesReferences: [{ id: 'I_kwDO7', number: 7, url: `https://github.com/${REPO}/issues/7`, repository: { id: 'R_1', name: 'widgets', owner: { id: 'O_1', login: 'acme' } } }],
  statusCheckRollup: [
    {
      __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS',
      detailsUrl: 'https://github.com/acme/widgets/actions/runs/1/job/2', startedAt: '2026-11-21T10:00:00Z', completedAt: '2026-11-21T10:05:00Z', workflowName: 'CI'
    },
    { __typename: 'StatusContext', context: 'deploy/preview', state: 'FAILURE', targetUrl: 'https://preview.example.com/12', createdAt: '2026-11-21T10:06:00Z' }
  ],
  labels: [{ id: 'L_1', name: 'feature', description: '', color: 'aaaaaa' }],
  additions: 60,
  deletions: 2
}

const hunk = Array.from({ length: 15 }, (_, i) => `+line ${i + 1}`).join('\n')
const reviewComments12 = [
  {
    id: 5001, html_url: `https://github.com/${REPO}/pull/12#discussion_r5001`, path: 'src/resize.ts', line: null, original_line: 40,
    diff_hunk: `@@ -1,3 +1,15 @@\n${hunk}`, body: 'Zero width divides by zero here.', user: { login: 'bo' },
    created_at: '2026-11-20T11:00:30Z', commit_id: SHA_A
  },
  {
    id: 5002, html_url: `https://github.com/${REPO}/pull/12#discussion_r5002`, path: 'src/resize.ts', line: 42, original_line: 42,
    diff_hunk: '@@ -1 +1 @@\n+x', body: 'Fixed.', user: { login: 'ana' }, created_at: '2026-11-20T12:00:00Z', commit_id: SHA_B, in_reply_to_id: 5001
  }
]

/** The REST view of pr12's reviews: numeric ids and html_url anchors. */
const restReview = (id: number, nodeId: string, state: string, submittedAt: string, body = '') => ({
  id, node_id: nodeId, html_url: `https://github.com/${REPO}/pull/12#pullrequestreview-${id}`, state, body, user: { login: 'bo' }, submitted_at: submittedAt
})
const restReviews12 = [
  restReview(9001, 'PRR_kwDOAAA1', 'CHANGES_REQUESTED', '2026-11-20T11:00:00Z', 'Handle the zero-width case.'),
  restReview(9002, 'PRR_kwDOAAA2', 'COMMENTED', '2026-11-20T11:01:00Z'),
  restReview(9003, 'PRR_kwDOAAA3', 'APPROVED', '2026-11-21T11:00:00Z', 'LGTM')
]

const issue7 = {
  number: 7, title: 'Widgets cannot be resized', body: 'Users want to resize.', url: `https://github.com/${REPO}/issues/7`,
  createdAt: '2026-11-01T08:00:00Z', comments: [{ id: 'IC_1', body: '+1' }, { id: 'IC_2', body: '+1' }]
}

const pr13 = {
  number: 13, title: 'Fix typo', body: null, url: `https://github.com/${REPO}/pull/13`, author: null, createdAt: '2026-11-22T10:00:00Z',
  mergedAt: null, closedAt: null, state: 'OPEN', headRefName: 'fix/typo', baseRefName: 'main', commits: [], files: [], reviews: [],
  comments: [], closingIssuesReferences: [], statusCheckRollup: [], labels: [], additions: 1, deletions: 1
}

/** The gh answers a signed-in user in acme/widgets would get. */
function baseTable(): Record<string, Reply> {
  return {
    'gh auth status': { stdout: 'github.com\n  ✓ Logged in to github.com account ana' },
    'gh repo view --json nameWithOwner': json({ nameWithOwner: REPO }),
    [viewKey(12)]: json(pr12),
    [commentsKey(12)]: json(reviewComments12),
    [reviewsKey(12)]: json(restReviews12),
    [viewKey(13)]: json(pr13),
    [commentsKey(13)]: json([]),
    [viewKey(14)]: notFound,
    [`gh issue view 7 --repo ${REPO} --json number,title,body,url,createdAt,comments`]: json(issue7)
  }
}

const input = (scope: GithubInput['scope'], extra: Partial<GithubInput> = {}): GithubInput => ({ repo: '/work/widgets', scope, ...extra })
const byId = (records: EvidenceRecord[], id: string) => {
  const found = records.find(r => r.id === id)
  assert.ok(found, `missing record ${id}; have ${records.map(r => r.id).join(', ')}`)
  return found
}
const prIds = (records: EvidenceRecord[]) => records.filter(r => r.kind === 'pr').map(r => r.id)

describe('github adapter: which PRs', () => {
  test('unions scope.prs, the branch and the merge dates, and dedupes', async () => {
    const table = baseTable()
    table[`gh pr list --repo ${REPO} --head=feat/resize --state all --limit 61 --json number`] = json([{ number: 12 }, { number: 13 }])
    table[`gh pr list --repo ${REPO} --state merged --search=merged:2026-11-01..2026-11-30 --limit 61 --json number`] = json([{ number: 13 }, { number: 12 }])
    const { run, calls } = fakeRunner(table)
    const out = await githubAdapter.collect(input({ prs: [12], branch: { name: 'feat/resize' }, since: '2026-11-01', until: '2026-11-30' }, { run }))
    assert.deepEqual(prIds(out.records), [`gh:pr:${REPO}#12`, `gh:pr:${REPO}#13`])
    assert.equal(calls.filter(c => c[1] === 'pr' && c[2] === 'view').length, 2, 'each PR is viewed once')
    assert.ok(calls.every(c => c[0] === 'gh'))
    assert.deepEqual(out.warnings, [])
  })

  test('uses >= and <= when only one side of the date range is set', async () => {
    const table = baseTable()
    table[`gh pr list --repo ${REPO} --state merged --search=merged:>=2026-11-01 --limit 61 --json number`] = json([{ number: 12 }])
    table[`gh pr list --repo ${REPO} --state merged --search=merged:<=2026-11-30 --limit 61 --json number`] = json([{ number: 13 }])
    const since = await githubAdapter.collect(input({ since: '2026-11-01' }, { run: fakeRunner(table).run }))
    assert.deepEqual(prIds(since.records), [`gh:pr:${REPO}#12`])
    const until = await githubAdapter.collect(input({ until: '2026-11-30' }, { run: fakeRunner(table).run }))
    assert.deepEqual(prIds(until.records), [`gh:pr:${REPO}#13`])
  })

  test('falls back to the PRs that contain the SHAs, deduped', async () => {
    const table = baseTable()
    table[`gh api repos/${REPO}/commits/${SHA_A}/pulls`] = json([{ number: 12, state: 'closed' }])
    table[`gh api repos/${REPO}/commits/${SHA_B}/pulls`] = json([{ number: 12, state: 'closed' }])
    const { run, calls } = fakeRunner(table)
    const out = await githubAdapter.collect(input({}, { run, shas: [SHA_A, SHA_B] }))
    assert.deepEqual(prIds(out.records), [`gh:pr:${REPO}#12`])
    assert.equal(calls.filter(c => c[1] === 'api' && c[2]!.endsWith('/pulls')).length, 2)
  })

  test('does not look up SHAs when the scope already found PRs', async () => {
    const { run, calls } = fakeRunner(baseTable())
    const out = await githubAdapter.collect(input({ prs: [13] }, { run, shas: [SHA_A] }))
    assert.deepEqual(prIds(out.records), [`gh:pr:${REPO}#13`])
    assert.ok(!calls.some(c => c.join(' ').includes('/commits/')))
  })

  test('looks up at most 40 SHAs and says so', async () => {
    const shas = Array.from({ length: 45 }, (_, i) => i.toString(16).padStart(40, '0'))
    const { run, calls } = fakeRunner(baseTable(), argv => (argv[1] === 'api' && argv[2]!.includes('/commits/') ? json([]) : undefined!))
    const out = await githubAdapter.collect(input({}, { run, shas }))
    assert.equal(calls.filter(c => c[1] === 'api').length, 40)
    assert.ok(out.warnings.some(w => w.includes('40 of 45 commits')), out.warnings.join('\n'))
  })

  test('caps the PRs at EVIDENCE_LIMITS.prs with a warning', async () => {
    const prs = Array.from({ length: EVIDENCE_LIMITS.prs + 5 }, (_, i) => 100 + i)
    const minimal = (argv: readonly string[]): Reply => {
      if (argv[2] === 'view') return json({ ...pr13, number: Number(argv[3]), url: `https://github.com/${REPO}/pull/${argv[3]}` })
      if (argv[1] === 'api') return json([])
      return undefined!
    }
    const { run, calls } = fakeRunner(baseTable(), minimal)
    const out = await githubAdapter.collect(input({ prs }, { run }))
    assert.equal(prIds(out.records).length, EVIDENCE_LIMITS.prs)
    assert.equal(calls.filter(c => c[1] === 'pr' && c[2] === 'view').length, EVIDENCE_LIMITS.prs)
    assert.ok(out.warnings.some(w => w.includes(`found ${prs.length} PRs`)), out.warnings.join('\n'))
  })

  test('uses ghRepo when given instead of asking gh', async () => {
    const { run, calls } = fakeRunner(baseTable())
    await githubAdapter.collect(input({ prs: [13] }, { run, ghRepo: REPO }))
    assert.ok(!calls.some(c => c[1] === 'repo'))
  })
})

describe('github adapter: records and links', () => {
  test('turns a PR into pr, comment, review, check and issue records with their links', async () => {
    const { run } = fakeRunner(baseTable())
    const { records, links, warnings } = await githubAdapter.collect(input({ prs: [12] }, { run }))
    assert.deepEqual(warnings, [])
    const prId = `gh:pr:${REPO}#12`

    const pr = byId(records, prId)
    assert.equal(pr.source, 'github')
    assert.equal(pr.kind, 'pr')
    assert.equal(pr.at, Date.parse('2026-11-21T12:00:00Z'))
    assert.equal(pr.title, '#12 Add widget resizing')
    assert.equal(pr.text, pr12.body)
    assert.deepEqual(pr.ref, { kind: 'github', url: pr12.url, repo: REPO, number: 12 })
    assert.deepEqual(pr.meta, {
      number: 12, state: 'MERGED', author: 'ana', head: 'feat/resize', base: 'main', createdAt: '2026-11-20T10:00:00Z',
      mergedAt: '2026-11-21T12:00:00Z', labels: ['feature'], additions: 60, deletions: 2,
      files: ['src/resize.ts', 'test/resize.test.ts'], sessionLinks: [THREAD], commits: [SHA_A, SHA_B]
    })
    assert.ok(links.some(l => l.from === prId && l.to === `git:commit:${SHA_A}` && l.why === 'contains'))
    assert.ok(links.some(l => l.from === prId && l.to === `git:commit:${SHA_B}` && l.why === 'contains'))

    const comment = byId(records, `gh:comment:${pr12.comments[0]!.url}`)
    assert.equal(comment.kind, 'pr_comment')
    assert.equal(comment.title, 'cy on #12')
    assert.equal(comment.text, 'Does this cover touch?')
    assert.deepEqual(comment.meta, { author: 'cy', kind: 'conversation' })
    assert.deepEqual(comment.ref, { kind: 'github', url: pr12.comments[0]!.url, repo: REPO, number: 12 })

    const rc = byId(records, 'gh:review-comment:5001')
    assert.equal(rc.kind, 'pr_comment')
    assert.equal(rc.title, 'bo on src/resize.ts:40', 'falls back to original_line when line is null')
    assert.equal(rc.text, 'Zero width divides by zero here.')
    assert.deepEqual(rc.ref, { kind: 'github', url: reviewComments12[0]!.html_url, repo: REPO, number: 12, path: 'src/resize.ts', line: 40 })
    assert.equal(rc.meta.kind, 'review')
    assert.equal(rc.meta.line, null)
    assert.equal(rc.meta.originalLine, 40)
    assert.equal(rc.meta.commit, SHA_A)
    assert.equal(rc.meta.inReplyTo, null)
    const hunkLines = (rc.meta.diffHunk as string).split('\n')
    assert.equal(hunkLines.length, 12)
    assert.equal(hunkLines.at(-1), '+line 15')
    assert.equal(byId(records, 'gh:review-comment:5002').meta.inReplyTo, 5001)

    const reviews = records.filter(r => r.kind === 'review')
    assert.deepEqual(reviews.map(r => r.title), ['bo CHANGES_REQUESTED #12', 'bo APPROVED #12'], 'the empty COMMENTED review is skipped')
    const review = byId(records, `gh:review:${REPO}#12:PRR_kwDOAAA1`)
    assert.deepEqual(review.meta, { author: 'bo', state: 'CHANGES_REQUESTED' })
    assert.equal(review.text, 'Handle the zero-width case.')
    assert.equal(review.at, Date.parse('2026-11-20T11:00:00Z'))
    assert.equal((review.ref as { url: string }).url, restReviews12[0]!.html_url, 'cites the review anchor from REST')
    assert.equal((byId(records, `gh:review:${REPO}#12:PRR_kwDOAAA3`).ref as { url: string }).url, restReviews12[2]!.html_url)
    assert.ok(links.some(l => l.from === 'gh:review-comment:5002' && l.to === 'gh:review-comment:5001' && l.why === 'answers'))
    assert.equal(rc.meta.thread, 'gh:review-comment:5001')
    assert.equal(byId(records, 'gh:review-comment:5002').meta.thread, 'gh:review-comment:5001')

    const run1 = byId(records, `gh:check:${REPO}#12:test`)
    assert.equal(run1.title, 'test: SUCCESS')
    assert.equal(run1.text, '')
    assert.equal(run1.at, Date.parse('2026-11-21T10:05:00Z'))
    assert.deepEqual(run1.meta, { name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS', workflow: 'CI' })
    assert.equal((run1.ref as { url: string }).url, pr12.statusCheckRollup[0]!.detailsUrl)
    const status = byId(records, `gh:check:${REPO}#12:deploy/preview`)
    assert.equal(status.title, 'deploy/preview: FAILURE')
    assert.deepEqual(status.meta, { name: 'deploy/preview', status: 'COMPLETED', conclusion: 'FAILURE', workflow: null })
    assert.equal((status.ref as { url: string }).url, 'https://preview.example.com/12')

    const issue = byId(records, `gh:issue:${REPO}#7`)
    assert.equal(issue.title, '#7 Widgets cannot be resized')
    assert.equal(issue.text, 'Users want to resize.')
    assert.deepEqual(issue.meta, { number: 7, comments: 2 })
    assert.deepEqual(issue.ref, { kind: 'github', url: issue7.url, repo: REPO, number: 7 })
    assert.ok(links.some(l => l.from === prId && l.to === issue.id && l.why === 'closes'))

    for (const rec of records.filter(r => ['pr_comment', 'review', 'check'].includes(r.kind))) {
      assert.ok(links.some(l => l.from === rec.id && l.to === prId && l.why === 'answers'), `no answers link for ${rec.id}`)
    }
    assert.equal(new Set(records.map(r => r.id)).size, records.length, 'ids are unique')
  })

  test('an open PR with no body or author still gets a record', async () => {
    const { run } = fakeRunner(baseTable())
    const { records } = await githubAdapter.collect(input({ prs: [13] }, { run }))
    const pr = byId(records, `gh:pr:${REPO}#13`)
    assert.equal(pr.at, Date.parse('2026-11-22T10:00:00Z'))
    assert.equal(pr.text, '')
    assert.equal(pr.meta.author, 'ghost')
    assert.equal(pr.meta.mergedAt, null)
    assert.deepEqual(pr.meta.sessionLinks, [])
  })

  test('caps comments of both kinds together per PR and says so', async () => {
    const table = baseTable()
    const comments = Array.from({ length: 150 }, (_, i) => ({
      id: `IC_${i}`, url: `https://github.com/${REPO}/pull/12#issuecomment-${i}`, author: { login: 'cy' }, body: `c${i}`,
      createdAt: new Date(Date.UTC(2026, 10, 20, 0, i)).toISOString()
    }))
    const review = Array.from({ length: 60 }, (_, i) => ({ ...reviewComments12[1]!, id: 6000 + i, created_at: new Date(Date.UTC(2026, 10, 21, 0, i)).toISOString() }))
    table[viewKey(12)] = json({ ...pr12, comments })
    table[commentsKey(12)] = json(review)
    const { records, warnings } = await githubAdapter.collect(input({ prs: [12] }, { run: fakeRunner(table).run }))
    assert.equal(records.filter(r => r.kind === 'pr_comment').length, EVIDENCE_LIMITS.commentsPerPr)
    assert.ok(warnings.some(w => w.includes(`kept ${EVIDENCE_LIMITS.commentsPerPr} of 210 comments`)), warnings.join('\n'))
  })

  test('reads review comments from back-to-back paginated pages', async () => {
    const table = baseTable()
    table[commentsKey(12)] = { stdout: JSON.stringify([reviewComments12[0]]) + JSON.stringify([reviewComments12[1]]) }
    const { records } = await githubAdapter.collect(input({ prs: [12] }, { run: fakeRunner(table).run }))
    assert.equal(records.filter(r => r.id.startsWith('gh:review-comment:')).length, 2)
  })

  test('caps text and closing issues at their limits', async () => {
    const table = baseTable()
    const refs = Array.from({ length: 12 }, (_, i) => ({ number: 200 + i, repository: { name: 'widgets', owner: { login: 'acme' } } }))
    table[viewKey(12)] = json({ ...pr12, body: 'x'.repeat(EVIDENCE_LIMITS.text + 50), closingIssuesReferences: refs })
    const { run, calls } = fakeRunner(table, argv => (argv[1] === 'issue' ? json({ ...issue7, number: Number(argv[3]) }) : undefined!))
    const { records, links, warnings } = await githubAdapter.collect(input({ prs: [12] }, { run }))
    assert.equal(byId(records, `gh:pr:${REPO}#12`).text.length, EVIDENCE_LIMITS.text)
    assert.equal(calls.filter(c => c[1] === 'issue').length, 10)
    assert.equal(links.filter(l => l.why === 'closes').length, 10)
    assert.ok(warnings.some(w => w.includes('10 of 12 closing issues')), warnings.join('\n'))
  })

  test('fetches an issue closed by two PRs once', async () => {
    const table = baseTable()
    table[viewKey(13)] = json({ ...pr13, closingIssuesReferences: pr12.closingIssuesReferences })
    const { run, calls } = fakeRunner(table)
    const { records, links } = await githubAdapter.collect(input({ prs: [12, 13] }, { run }))
    assert.equal(calls.filter(c => c[1] === 'issue').length, 1)
    assert.equal(records.filter(r => r.kind === 'issue').length, 1)
    assert.equal(links.filter(l => l.why === 'closes').length, 2)
  })
})

describe('github adapter: review anchors', () => {
  const reviewUrl = (records: EvidenceRecord[], id: string) => (byId(records, `gh:review:${REPO}#12:${id}`).ref as { url: string }).url

  test('matches REST reviews by node id, whatever their order', async () => {
    const table = baseTable()
    table[reviewsKey(12)] = json([...restReviews12].reverse())
    const { records, warnings } = await githubAdapter.collect(input({ prs: [12] }, { run: fakeRunner(table).run }))
    assert.deepEqual(warnings, [])
    assert.equal(reviewUrl(records, 'PRR_kwDOAAA1'), restReviews12[0]!.html_url)
    assert.equal(reviewUrl(records, 'PRR_kwDOAAA3'), restReviews12[2]!.html_url)
  })

  test('falls back to author and submit time when node ids differ', async () => {
    const table = baseTable()
    table[reviewsKey(12)] = json(restReviews12.map(r => ({ ...r, node_id: `other_${r.id}` })))
    const { records } = await githubAdapter.collect(input({ prs: [12] }, { run: fakeRunner(table).run }))
    assert.equal(reviewUrl(records, 'PRR_kwDOAAA1'), restReviews12[0]!.html_url)
    assert.equal(reviewUrl(records, 'PRR_kwDOAAA3'), restReviews12[2]!.html_url)
  })

  test('builds the anchor from the numeric id when REST gives no html_url', async () => {
    const table = baseTable()
    table[reviewsKey(12)] = json(restReviews12.map(({ html_url: _, ...r }) => r))
    const { records } = await githubAdapter.collect(input({ prs: [12] }, { run: fakeRunner(table).run }))
    assert.equal(reviewUrl(records, 'PRR_kwDOAAA1'), `${pr12.url}#pullrequestreview-9001`)
  })

  test('a REST failure warns once for the PR and keeps the PR url, with stable ids', async () => {
    const table = baseTable()
    table[reviewsKey(12)] = { code: 1, stderr: 'HTTP 502: Bad Gateway' }
    const { records, warnings } = await githubAdapter.collect(input({ prs: [12] }, { run: fakeRunner(table).run }))
    const reviewWarnings = warnings.filter(w => w.includes('PR #12') && w.includes('HTTP 502'))
    assert.equal(reviewWarnings.length, 1, warnings.join('\n'))
    assert.equal(warnings.length, 1)
    assert.equal(reviewUrl(records, 'PRR_kwDOAAA1'), pr12.url)
    assert.equal(reviewUrl(records, 'PRR_kwDOAAA3'), pr12.url)
    assert.deepEqual(records.filter(r => r.kind === 'review').map(r => r.id), [`gh:review:${REPO}#12:PRR_kwDOAAA1`, `gh:review:${REPO}#12:PRR_kwDOAAA3`])
  })

  test('does not ask REST when no review would become a record', async () => {
    const { run, calls } = fakeRunner(baseTable())
    await githubAdapter.collect(input({ prs: [13] }, { run }))
    assert.ok(!calls.some(c => c.join(' ') === reviewsKey(13)))
  })
})

describe('github adapter: review comment threads', () => {
  const rc = (id: number, minute: number, inReplyTo?: number) => ({
    ...reviewComments12[0]!, id, html_url: `https://github.com/${REPO}/pull/12#discussion_r${id}`,
    created_at: new Date(Date.UTC(2026, 10, 20, 0, minute)).toISOString(), ...(inReplyTo !== undefined ? { in_reply_to_id: inReplyTo } : {})
  })
  const answers = (links: { from: string; to: string; why: string }[], from: number) =>
    links.filter(l => l.from === `gh:review-comment:${from}` && l.why === 'answers' && l.to.startsWith('gh:review-comment:')).map(l => l.to)

  test('links each reply to its parent and threads a 3-deep chain to its first comment', async () => {
    const table = baseTable()
    table[commentsKey(12)] = json([rc(7001, 1), rc(7002, 2, 7001), rc(7003, 3, 7002), rc(7010, 4)])
    const { records, links } = await githubAdapter.collect(input({ prs: [12] }, { run: fakeRunner(table).run }))
    assert.deepEqual(answers(links, 7001), [])
    assert.deepEqual(answers(links, 7002), ['gh:review-comment:7001'])
    assert.deepEqual(answers(links, 7003), ['gh:review-comment:7002'])
    for (const id of [7001, 7002, 7003]) assert.equal(byId(records, `gh:review-comment:${id}`).meta.thread, 'gh:review-comment:7001')
    assert.equal(byId(records, 'gh:review-comment:7010').meta.thread, 'gh:review-comment:7010')
    assert.equal(byId(records, 'gh:review-comment:7003').meta.inReplyTo, 7002, 'inReplyTo is kept')
  })

  test('a reply whose parent was capped away has no parent link and starts its own thread', async () => {
    const table = baseTable()
    const conversation = Array.from({ length: EVIDENCE_LIMITS.commentsPerPr - 2 }, (_, i) => ({
      id: `IC_${i}`, url: `https://github.com/${REPO}/pull/12#issuecomment-${i}`, author: { login: 'cy' }, body: `c${i}`,
      createdAt: new Date(Date.UTC(2026, 10, 20, 1, i)).toISOString()
    }))
    table[viewKey(12)] = json({ ...pr12, comments: conversation })
    // 7100 sorts last and is cut by the cap; 7101 answers it, 7102 answers 7101.
    table[commentsKey(12)] = json([rc(7100, 60 * 24 * 5), rc(7101, 1, 7100), rc(7102, 2, 7101)])
    const { records, links, warnings } = await githubAdapter.collect(input({ prs: [12] }, { run: fakeRunner(table).run }))
    assert.ok(warnings.some(w => w.includes(`kept ${EVIDENCE_LIMITS.commentsPerPr} of`)), warnings.join('\n'))
    assert.ok(!records.some(r => r.id === 'gh:review-comment:7100'))
    assert.deepEqual(answers(links, 7101), [])
    assert.deepEqual(answers(links, 7102), ['gh:review-comment:7101'])
    assert.equal(byId(records, 'gh:review-comment:7101').meta.thread, 'gh:review-comment:7101')
    assert.equal(byId(records, 'gh:review-comment:7102').meta.thread, 'gh:review-comment:7101')
    assert.ok(!links.some(l => l.to === 'gh:review-comment:7100'))
  })
})

describe('github adapter: expected problems become warnings', () => {
  test('gh not installed', async () => {
    const enoent = Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' })
    const { run, calls } = fakeRunner({ 'gh auth status': enoent })
    const out = await githubAdapter.collect(input({ prs: [12] }, { run }))
    assert.deepEqual(out.records, [])
    assert.deepEqual(out.links, [])
    assert.equal(out.warnings.length, 1)
    assert.match(out.warnings[0]!, /not installed/)
    assert.equal(calls.length, 1)
  })

  test('gh not signed in', async () => {
    const { run, calls } = fakeRunner({ 'gh auth status': { code: 1, stderr: 'You are not logged into any GitHub hosts. To log in, run: gh auth login' } })
    const out = await githubAdapter.collect(input({ prs: [12] }, { run }))
    assert.deepEqual(out.records, [])
    assert.equal(out.warnings.length, 1)
    assert.match(out.warnings[0]!, /not signed in/)
    assert.equal(calls.length, 1)
  })

  test('a repo with no GitHub remote', async () => {
    const table = baseTable()
    table['gh repo view --json nameWithOwner'] = { code: 1, stderr: 'none of the git remotes configured for this repository point to a known GitHub host' }
    const out = await githubAdapter.collect(input({ prs: [12] }, { run: fakeRunner(table).run }))
    assert.deepEqual(out.records, [])
    assert.match(out.warnings[0]!, /no GitHub repository found/)
  })

  test('a PR that 404s is a warning and the others are still collected', async () => {
    const { run } = fakeRunner(baseTable())
    const out = await githubAdapter.collect(input({ prs: [12, 14, 13] }, { run }))
    assert.deepEqual(prIds(out.records), [`gh:pr:${REPO}#12`, `gh:pr:${REPO}#13`])
    assert.equal(out.warnings.length, 1)
    assert.match(out.warnings[0]!, /PR #14 .*Could not resolve/)
  })

  test('review comments that fail to load leave the rest of the PR', async () => {
    const table = baseTable()
    table[commentsKey(12)] = { code: 1, stderr: 'HTTP 502' }
    const out = await githubAdapter.collect(input({ prs: [12] }, { run: fakeRunner(table).run }))
    assert.ok(out.records.some(r => r.kind === 'review'))
    assert.ok(!out.records.some(r => r.id.startsWith('gh:review-comment:')))
    assert.ok(out.warnings.some(w => w.includes('HTTP 502')))
  })
})

describe('sessionLinksIn', () => {
  test('finds code and chat links, with thread queries, deduped', () => {
    const body = [
      '<!-- generated -->',
      `_Requested by **Ana** · [project thread](${THREAD})_`,
      `Again: ${THREAD}.`,
      'Chat: https://claude.ai/chat/0b1c2d3e-aaaa-bbbb-cccc-1234567890ab, and https://claude.ai/code/session_01QQ',
      'Not these: https://claude.ai/settings https://example.com/code/x'
    ].join('\n')
    assert.deepEqual(sessionLinksIn(body), [THREAD, 'https://claude.ai/chat/0b1c2d3e-aaaa-bbbb-cccc-1234567890ab', 'https://claude.ai/code/session_01QQ'])
    assert.deepEqual(sessionLinksIn(''), [])
  })
})

describe('github adapter: read-only', () => {
  test('only ever issued read-only gh commands', () => {
    assert.ok(allCalls.length > 20)
    for (const argv of allCalls) {
      const line = argv.join(' ')
      assert.equal(argv[0], 'gh', line)
      assert.ok(!/\b(create|edit|merge|close|reopen|comment|review|delete|ready|lock)\b/.test(argv.slice(1, 3).join(' ')), line)
      assert.ok(!argv.some(a => /^(-X|--method)$/.test(a) || /^(-X|--method=)(POST|PATCH|PUT|DELETE)/i.test(a)), line)
      assert.ok(!argv.some(a => /^(-f|-F|--field|--raw-field|--input)$/.test(a)), line)
      const allowed = ['auth status', 'repo view', 'pr list', 'pr view', 'issue view', 'api']
      assert.ok(allowed.some(prefix => argv.slice(1).join(' ').startsWith(prefix)), line)
      if (argv[1] === 'api') {
        const path = argv.at(-1)!
        const gets = [/^repos\/[\w.-]+\/[\w.-]+\/commits\/[0-9a-f]+\/pulls$/, /^repos\/[\w.-]+\/[\w.-]+\/pulls\/\d+\/(comments|reviews)$/]
        assert.ok(gets.some(re => re.test(path)), line)
        assert.ok(argv.slice(2, -1).every(a => a === '--paginate'), line)
      }
    }
  })
})
