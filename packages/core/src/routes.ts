import { askAbout, handToClaude, itemsInArea, runRoute, suggestGroups, type Deps } from './agents/ops.ts'
import { answerThread } from './agents/comments.ts'
import { mentionsClaude, pointOf, type Thread } from './comments.ts'
import { answerKey, markStudied } from './defense/answers.ts'
import { toBriefHtml, toBriefMarkdown } from './defense/brief.ts'
import { DefenseStore, gradeAnswer, markBoard, type Drill } from './defense/defense.ts'
import { listSessions } from './evidence/claude-code.ts'
import { collectChange } from './evidence/collect.ts'
import { cachedDiscovery, knownRepos, resolveWhat, type LocalRepo } from './evidence/quick.ts'
import { githubRepoOf } from './evidence/git.ts'
import { cite, githubRepoFrom } from './evidence/provenance.ts'
import { runCommand } from './evidence/run.ts'
import type { ChangeScope, RecordKind, SourceKind } from './evidence/types.ts'
import { toCsv, toHtml, toMarkdown } from './export.ts'
import { InvalidChange } from './sanitize.ts'
import type { Services } from './services.ts'
import { NotFound } from './store.ts'
import type { Board } from './types.ts'
import { allRecords, buildWhatHappened } from './whathappened/build.ts'
import { explainStack, prsOf, stackOf, stackOrder } from './whathappened/stack.ts'

/** A response that is a file to save rather than JSON. */
export type FileReply = { file: { name: string; type: string; body: string } }

type Request = { method: string; parts: string[]; url: URL; body: () => Promise<Record<string, unknown>>; signal: AbortSignal }

const deps = (s: Services): Deps => ({ boards: s.boards, evidence: s.evidence, agents: s.agents, model: s.model })

/** The evidence records cited anywhere on a board, with how each reads and where it opens. */
export function citationsFor(s: Services, board: Board) {
  const ids = [...new Set(board.items.flatMap(i => (i.kind === 'card' || i.kind === 'arrow' ? (i.evidence ?? []) : [])))]
  const records = s.evidence.records(ids)
  const change = s.evidence.changeForBoard(board.id)
  // Commit links need the GitHub repo; any GitHub record of the change names it.
  const gh = githubRepoFrom(records) ?? (change ? githubRepoFrom(s.evidence.timeline(change.id, { sources: ['github'], limit: 1 }).records) : undefined)
  return Object.fromEntries(records.map(r => [r.id, { ...cite(r.ref, gh), title: r.title, kind: r.kind, source: r.source, at: r.at, text: r.text.slice(0, 1200), redactions: r.redactions, ...byOf(r.kind, r.meta) }]))
}

/** Who a record is by, for a citation's preview: a commit or comment author, or who spoke in a session. */
function byOf(kind: RecordKind, meta: Record<string, unknown>): { by?: string } {
  if (kind === 'session_message' || kind === 'session_tool') return meta.role === 'user' ? { by: 'you' } : meta.role === 'assistant' ? { by: 'claude' } : {}
  return typeof meta.author === 'string' && meta.author ? { by: meta.author.slice(0, 80) } : {}
}

/** A drill as the page sees it while it runs: no expected answers, no evidence, until a question is answered. */
function drillView(drill: Drill) {
  return {
    ...drill,
    questions: drill.questions.map(q => {
      const answered = drill.answers.some(a => a.question === q.id)
      return answered ? q : { id: q.id, kind: q.kind, area: q.area, prompt: q.prompt, card: q.card }
    })
  }
}

function defenseState(s: Services, changeId: string) {
  const change = s.evidence.change(changeId)
  const board = change.board ? s.boards.getBoard(change.board) : null
  const standings = board ? s.defense.standings(changeId, board) : []
  const questions = board ? s.defense.questionStandings(changeId, board) : []
  return {
    enabled: s.defense.enabled(changeId),
    standings,
    questions,
    readiness: DefenseStore.readiness(standings, questions),
    drills: s.defense.drills(changeId).map(d => ({ id: d.id, startedAt: d.startedAt, finishedAt: d.finishedAt, readiness: d.readiness, questions: d.questions.length, answered: d.answers.length }))
  }
}

/**
 * A comment from the person that mentions @claude starts an agent on the thread. Only that
 * explicit mention calls the model; one agent per thread at a time.
 */
const answering = (s: Services, threadId: string) => s.jobs.list().some(j => j.state === 'running' && j.kind === 'comment' && j.thread === threadId)

function answerIfAsked(s: Services, thread: Thread, text: string) {
  if (!mentionsClaude(text)) return undefined
  const first = thread.comments[0]?.text.replace(/\s+/g, ' ').slice(0, 60) ?? ''
  return s.jobs.start('comment', `Answer comment: ${first}`, { board: thread.board, item: thread.item ?? undefined, thread: thread.id }, ({ signal, update }) =>
    answerThread({ ...deps(s), comments: s.comments }, thread.id, { signal, onActivity: update })
  )
}

const isRepo = async (path: string) => (await runCommand(['git', '-C', path, 'rev-parse', '--show-toplevel'], { timeoutMs: 10_000 }).catch(() => ({ code: 1, stdout: '', stderr: '' })))

/** Routes for changes, evidence, Defense mode, agents and exports. Undefined when none matches. */
export async function moreRoutes(s: Services, r: Request): Promise<unknown | FileReply | undefined> {
  const { method, parts, url } = r
  const [a, id, b, c] = parts

  // --- changes and evidence ----------------------------------------------------------------------
  if (a === 'changes' && !id && method === 'GET') return { changes: s.evidence.listChanges() }
  if (a === 'changes' && id === 'quick' && !b && method === 'POST') {
    // One click on "Collect and explain" is the ask: create, collect, then one model call.
    const input = await r.body()
    const change = s.evidence.createChange(String(input.name ?? ''), (input.scope ?? {}) as ChangeScope)
    return { change, job: input.explain === false ? startCollect(s, change) : startCollectAndExplain(s, change) }
  }
  if (a === 'changes' && !id && method === 'POST') {
    const input = await r.body()
    return { change: s.evidence.createChange(String(input.name ?? ''), (input.scope ?? {}) as never) }
  }
  if (a === 'changes' && id) {
    if (!b && method === 'GET') return { change: s.evidence.change(id), jobs: s.jobs.list({ change: id }), ...defenseState(s, id) }
    if (!b && method === 'PATCH') {
      const input = await r.body()
      return { change: s.evidence.updateChange(id, { name: input.name as string | undefined, scope: input.scope as never }) }
    }
    if (!b && method === 'DELETE') {
      s.evidence.deleteChange(id)
      return { ok: true }
    }
    if (b === 'collect' && method === 'POST') {
      const change = s.evidence.change(id)
      if (busyWith(s, id, 'collect', 'explain')) throw new InvalidChange('Already collecting this change.')
      return { job: startCollect(s, change) }
    }
    if (b === 'timeline' && method === 'GET') {
      const list = (key: string) => url.searchParams.getAll(key).flatMap(v => v.split(',')).filter(Boolean)
      const page = s.evidence.timeline(id, {
        sources: list('source') as SourceKind[],
        kinds: list('kind') as RecordKind[],
        query: url.searchParams.get('q') ?? undefined,
        limit: Number(url.searchParams.get('limit') ?? 200),
        offset: Number(url.searchParams.get('offset') ?? 0)
      })
      const gh = githubRepoFrom(page.records) ?? githubRepoFrom(s.evidence.timeline(id, { sources: ['github'], limit: 1 }).records)
      return { total: page.total, records: page.records.map(rec => ({ ...rec, citation: cite(rec.ref, gh) })) }
    }
    if (b === 'what-happened' && method === 'POST') {
      const change = s.evidence.change(id)
      const input = await r.body()
      return {
        job: s.jobs.start('whathappened', `Explaining ${change.name}`, { change: id }, async ({ signal, update }) => {
          update('Reading the evidence and writing the explanation')
          const result = await buildWhatHappened({ boards: s.boards, evidence: s.evidence, runner: s.model }, id, { findings: input.findings, signal, onProgress: update })
          update(boardReady(result))
        })
      }
    }
    if (b === 'stack' && method === 'GET') return { ...stackOf(s.evidence, id), prs: stackOrder(prsOf(s.evidence, id)) }
    if (b === 'stack' && method === 'POST') {
      const change = s.evidence.change(id)
      if (s.jobs.list({ change: id }).some(j => j.state === 'running' && j.kind === 'stack')) throw new InvalidChange('Already explaining this stack.')
      if (prsOf(s.evidence, id).length < 2) throw new InvalidChange('A PR stack needs at least two PRs collected on this change.')
      return {
        job: s.jobs.start('stack', `Explaining each PR of ${change.name}`, { change: id }, async ({ signal, update }) => {
          const stack = await explainStack({ boards: s.boards, evidence: s.evidence, runner: s.model, run: s.run, projectsDir: s.projectsDir, adapters: s.adapters }, id, { signal, onProgress: update })
          update(`${stack.children.length} PR boards and the overview ready`)
        })
      }
    }
    if (b === 'defense' && method === 'GET') return defenseState(s, id)
    if (b === 'readiness' && method === 'POST') {
      s.evidence.change(id)
      const input = await r.body()
      s.defense.setEnabled(id, input.enabled === true)
      return defenseState(s, id)
    }
    if (b === 'drills' && method === 'POST') {
      const change = s.evidence.change(id)
      if (!change.board) throw new InvalidChange('Build the "What happened" board first: the drill asks about it.')
      const input = await r.body()
      const count = Math.min(Math.max(Number(input.count ?? 6) || 6, 1), 20)
      return { drill: drillView(s.defense.start(id, s.boards.getBoard(change.board), count)) }
    }
    if ((b === 'brief' || b === 'answers') && method === 'GET') {
      const change = s.evidence.change(id)
      if (!change.board) throw new InvalidChange('Build the "What happened" board first.')
      const key = answerKey(s.evidence, s.defense, change, s.boards.getBoard(change.board))
      if (b === 'answers') return { answers: key }
      const format = url.searchParams.get('format') ?? 'html'
      if (format !== 'html' && format !== 'md') throw new InvalidChange('a brief is html or md')
      const name = `defense-brief-${slug(change.name)}.${format}`
      // `view` shows the page in the app; otherwise it downloads.
      if (format === 'html' && url.searchParams.get('view')) return { page: toBriefHtml(key) }
      return { file: { name, type: format === 'html' ? 'text/html; charset=utf-8' : 'text/markdown; charset=utf-8', body: format === 'html' ? toBriefHtml(key) : toBriefMarkdown(key) } } satisfies FileReply
    }
    if (b === 'studied' && method === 'POST') {
      s.evidence.change(id)
      const input = await r.body()
      return { marked: markStudied(s.db, id, Array.isArray(input.records) ? input.records.map(String) : []) }
    }
  }

  if (a === 'drills' && id) {
    if (!b && method === 'GET') return { drill: drillView(s.defense.drill(id)) }
    if (!b && method === 'DELETE') {
      const drill = s.defense.drill(id)
      s.defense.deleteDrill(id)
      // The board shows where things stand without this drill.
      const board = s.boards.findBoard(drill.board)
      if (board) markBoard(s.boards, s.evidence, board, s.defense.standings(drill.change, board), s.defense.drills(drill.change))
      return { ok: true }
    }
    if (b === 'answers' && method === 'POST') {
      const drill = s.defense.drill(id)
      const input = await r.body()
      const asked = drill.questions.find(q => q.id === input.question)
      if (!asked) throw new NotFound('no such question in this drill')
      // A follow-up is graded as another attempt at the same question, asked more sharply.
      const followUp = typeof input.followUp === 'string' ? input.followUp.slice(0, 300) : ''
      const question = followUp ? { ...asked, prompt: `${asked.prompt}\nFollow-up: ${followUp}` } : asked
      const answer = String(input.answer ?? '')
      const grade = await gradeAnswer(s.model, question, answer, s.evidence.records(question.evidence), r.signal)
      s.defense.record(id, question.id, answer, grade)
      // Every answer counts right away: the board's marks and readiness follow it, and the last
      // answer finishes the test. Leaving a test part way keeps what was answered.
      const board = s.boards.findBoard(drill.board)
      let after = s.defense.drill(id)
      if (board) {
        const standings = s.defense.standings(drill.change, board)
        if (after.finishedAt === null && after.questions.every(q => after.answers.some(a => a.question === q.id))) {
          s.defense.finish(id, DefenseStore.readiness(standings, s.defense.questionStandings(drill.change, board)))
          after = s.defense.drill(id)
        }
        markBoard(s.boards, s.evidence, board, standings, s.defense.drills(drill.change))
      }
      return { grade, question: asked, drill: drillView(after) }
    }
    if (b === 'finish' && method === 'POST') {
      const drill = s.defense.drill(id)
      const board = s.boards.getBoard(drill.board)
      const standings = s.defense.standings(drill.change, board)
      const readiness = DefenseStore.readiness(standings, s.defense.questionStandings(drill.change, board))
      s.defense.finish(id, readiness)
      markBoard(s.boards, s.evidence, board, standings, s.defense.drills(drill.change))
      return { readiness, standings, drill: drillView(s.defense.drill(id)) }
    }
  }

  // --- sessions, transcripts, repos ---------------------------------------------------------------
  if (a === 'sessions' && method === 'GET') {
    const sessions = await listSessions({ projectsDir: s.projectsDir, repo: url.searchParams.get('repo') || undefined, since: url.searchParams.get('since') || undefined, until: url.searchParams.get('until') || undefined })
    return { sessions: sessions.slice(0, 200) }
  }
  if (a === 'transcripts' && method === 'GET') return { transcripts: s.evidence.transcripts() }
  if (a === 'transcripts' && method === 'POST') {
    const input = await r.body()
    return { transcript: s.evidence.addTranscript(String(input.name ?? ''), String(input.text ?? '')) }
  }
  if (a === 'repos' && !id && method === 'GET') return { repos: await pickerRepos(s, url.searchParams.get('refresh') === '1') }
  if (a === 'quick' && id === 'resolve' && method === 'POST') {
    const input = await r.body()
    const repos = await pickerRepos(s)
    const path = typeof input.repo === 'string' ? input.repo.trim().replace(/\/+$/, '') : ''
    let picked: LocalRepo | null = null
    if (path) {
      if (!path.startsWith('/')) throw new InvalidChange('give the repository as an absolute path')
      picked = repos.find(x => x.path === path) ?? null
      if (!picked) {
        const top = await isRepo(path)
        if (top.code !== 0) return { ok: false, error: `${path} is not a git repository.`, needsRepo: '' }
        const root = top.stdout.trim()
        picked = repos.find(x => x.path === root) ?? { path: root, name: root.split('/').pop() ?? root, github: await githubRepoOf(root, s.run).catch(() => null), touchedAt: 0 }
      }
    }
    return resolveWhat(String(input.text ?? '').slice(0, 2000), picked, repos, s.run)
  }
  if (a === 'repo' && method === 'GET') {
    const path = url.searchParams.get('path') ?? ''
    if (!path.startsWith('/')) throw new InvalidChange('give the repository as an absolute path')
    const top = await isRepo(path)
    if (top.code !== 0) return { ok: false, error: 'Not a git repository.' }
    const root = top.stdout.trim()
    const branches = await runCommand(['git', '-C', root, 'for-each-ref', '--sort=-committerdate', '--count=30', '--format=%(refname:short)', 'refs/heads'], { timeoutMs: 10_000 })
    return { ok: true, root, github: await githubRepoOf(root).catch(() => null), branches: branches.stdout.split('\n').filter(Boolean) }
  }

  // --- comments -----------------------------------------------------------------------------------
  if (a === 'boards' && id && b === 'comments') {
    if (method === 'GET') {
      s.boards.getBoard(id)
      const resolved = url.searchParams.get('resolved')
      return { threads: s.comments.threads({ board: id, item: url.searchParams.get('item') ?? undefined, resolved: resolved === 'all' ? undefined : resolved === 'true' }) }
    }
    if (method === 'POST') {
      const input = await r.body()
      const text = String(input.text ?? '')
      // `at` pins the thread to a spot on the board instead of an item.
      const at = input.at === undefined || input.at === null ? null : pointOf(input.at)
      const thread = s.comments.create(id, { item: typeof input.item === 'string' ? input.item : null, at, author: 'you', text })
      return { thread, job: answerIfAsked(s, thread, text) }
    }
  }
  if (a === 'comment-threads' && id && method === 'POST') {
    if (b === 'replies') {
      const input = await r.body()
      const text = String(input.text ?? '')
      // Checked before the reply is kept, so a refused ask leaves the thread as it was.
      if (mentionsClaude(text) && answering(s, id)) throw new InvalidChange('Claude is already answering this thread.')
      // Asking Claude in a resolved thread reopens it: the answer is still to come.
      const thread = s.comments.reply(id, { author: 'you', text, resolve: mentionsClaude(text) ? false : undefined })
      return { thread, job: answerIfAsked(s, thread, text) }
    }
    if (b === 'resolve') {
      const input = await r.body()
      return { thread: s.comments.resolve(id, input.resolved !== false) }
    }
    if (b === 'move') return { thread: s.comments.move(id, pointOf(await r.body())) }
  }

  // --- citations, exports, agents on a board -------------------------------------------------------
  if (a === 'boards' && id) {
    if (b === 'citations' && method === 'GET') {
      const board = s.boards.getBoard(id)
      return { citations: citationsFor(s, board), change: s.evidence.changeForBoard(id) }
    }
    if (b === 'export' && method === 'GET') {
      const board = s.boards.getBoard(id)
      const change = s.evidence.changeForBoard(id)
      const records = change ? allRecords(s.evidence, change.id) : s.evidence.records(board.items.flatMap(i => (i.kind === 'card' ? (i.evidence ?? []) : [])))
      const format = url.searchParams.get('format') ?? 'md'
      if (!['md', 'csv', 'html'].includes(format)) throw new InvalidChange('export as md, csv or html')
      const name = slug(board.name)
      if (format === 'csv') return { file: { name: `${name}.csv`, type: 'text/csv; charset=utf-8', body: toCsv(board, records) } } satisfies FileReply
      if (format === 'html') return { file: { name: `${name}.html`, type: 'text/html; charset=utf-8', body: toHtml(board, records) } } satisfies FileReply
      return { file: { name: `${name}.md`, type: 'text/markdown; charset=utf-8', body: toMarkdown(board, records) } } satisfies FileReply
    }
    if (b === 'hand' && method === 'POST') {
      const input = await r.body()
      const item = String(input.item ?? '')
      if (s.jobs.running('hand', { board: id, item })) throw new InvalidChange('Claude is already on this one.')
      const board = s.boards.getBoard(id)
      const note = board.items.find(i => i.id === item)
      if (!note) throw new NotFound('no such item on this board')
      const label = `Hand to Claude: ${'text' in note ? note.text.slice(0, 60) : 'title' in note ? note.title : item}`
      return { job: s.jobs.start('hand', label, { board: id, item }, ({ signal, update }) => handToClaude(deps(s), id, item, { signal, onActivity: update })) }
    }
    if (b === 'ask' && method === 'POST') {
      const input = await r.body()
      const board = s.boards.getBoard(id)
      const area = input.area as { x: number; y: number; w: number; h: number } | undefined
      const ids = Array.isArray(input.ids) ? input.ids.map(String) : area ? itemsInArea(board, area) : []
      const question = String(input.question ?? '')
      return { job: s.jobs.start('ask', `Ask: ${question.slice(0, 60)}`, { board: id }, ({ signal }) => askAbout(deps(s), id, question, ids, { signal })) }
    }
    if (b === 'group-suggestions' && method === 'POST') {
      if (s.jobs.running('group', { board: id })) throw new InvalidChange('Already sorting this board.')
      return { job: s.jobs.start('group', 'Suggesting groups', { board: id }, ({ signal }) => suggestGroups(deps(s), id, { signal })) }
    }
    if (b === 'run-route' && method === 'POST') {
      if (s.jobs.running('route', { board: id })) throw new InvalidChange('The route is already running.')
      return {
        job: s.jobs.start('route', 'Running the route', { board: id }, ({ signal, update }) =>
          runRoute(deps(s), id, { signal, onProgress: p => update(`Stop ${p.stop} of ${p.stops}: ${p.label} (${p.working} item${p.working === 1 ? '' : 's'})`) })
        )
      }
    }
  }

  // The demo board: every component on made-up data, built without a model call (see demo.ts).
  if (a === 'demo' && !id && method === 'POST') {
    const { kitchenSink } = await import('./demo.ts')
    return await kitchenSink(s.boards)
  }
  if (a === 'jobs' && !id && method === 'GET') return { jobs: s.jobs.list({ board: url.searchParams.get('board') ?? undefined, change: url.searchParams.get('change') ?? undefined }) }
  if (a === 'jobs' && id && b === 'stop' && method === 'POST') return { stopped: s.jobs.stop(id) }
  void c
  return undefined
}

/** A job of one of these kinds is running on the change. */
const busyWith = (s: Services, change: string, ...kinds: string[]) => s.jobs.list({ change }).some(j => j.state === 'running' && kinds.includes(j.kind))

const collected = (result: { records: number; links: number; redactions: number }) =>
  `${result.records} records, ${result.links} links${result.redactions ? `, ${result.redactions} secrets stripped` : ''}`
const boardReady = (result: { cited: number; inferred: number }) => `Board ready: ${result.cited} cited cards, ${result.inferred} inferred`

/** Collect a change's evidence in the background. No model call. */
function startCollect(s: Services, change: { id: string; name: string }) {
  return s.jobs.start('collect', `Collecting evidence for ${change.name}`, { change: change.id }, async ({ update }) => {
    update('Reading sessions, git and GitHub')
    update(collected(await collectChange(s.boards, s.evidence, change.id, s.adapters, { run: s.run, projectsDir: s.projectsDir })))
  })
}

/**
 * Collect, then explain, as one background job. Nothing collected means nothing to explain: the
 * job stops there with a reason and makes no model call.
 */
function startCollectAndExplain(s: Services, change: { id: string; name: string }) {
  return s.jobs.start('explain', `Explaining ${change.name}`, { change: change.id }, async ({ signal, update }) => {
    update('Collecting…')
    const result = await collectChange(s.boards, s.evidence, change.id, s.adapters, { run: s.run, projectsDir: s.projectsDir })
    if (signal.aborted) return
    if (result.records === 0) throw new Error(`Nothing collected, so nothing to explain.${result.warnings.length ? ` ${result.warnings.join(' ')}` : ' Check the scope on the change page.'}`)
    update(`Explaining… (${collected(result)})`)
    const built = await buildWhatHappened({ boards: s.boards, evidence: s.evidence, runner: s.model }, change.id, { signal, onProgress: p => update(`Explaining… ${p}`) })
    update(boardReady(built))
  })
}

/** Repos for the picker: those used by changes, then clones found under the home folder. */
async function pickerRepos(s: Services, refresh = false): Promise<LocalRepo[]> {
  const used = s.evidence.listChanges().flatMap(c => (c.scope.repo ? [{ path: c.scope.repo, at: c.updatedAt }] : []))
  return knownRepos(used, await cachedDiscovery({ home: s.home, refresh }))
}

const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'board'
