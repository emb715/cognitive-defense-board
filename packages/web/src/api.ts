import type { Job } from '../../core/src/agents/jobs.ts'
import type { Point, Thread } from '../../core/src/comments.ts'
import type { AnswerKey } from '../../core/src/defense/answers.ts'
import type { AreaStanding, Grade, Question, QuestionStanding } from '../../core/src/defense/defense.ts'
import type { Citation } from '../../core/src/evidence/provenance.ts'
import type { Change as Work, ChangeSummary } from '../../core/src/evidence/store.ts'
import type { LocalRepo, Resolved } from '../../core/src/evidence/quick.ts'
import type { ChangeScope, EvidenceRecord } from '../../core/src/evidence/types.ts'
import type { Board, Change, Layout, Proposal } from '../../core/src/types.ts'
import type { Stack, StackPr } from '../../core/src/whathappened/stack.ts'

export type { LocalRepo, Resolved, Stack, StackPr, Thread }
export type { AnswerKey, AreaStanding, QuestionStanding, ChangeScope, ChangeSummary, Citation, Grade, Job, Question, Work }
export type CitationInfo = Citation & { title: string; kind: string; source: string; at: number; text: string; redactions: number; /** Who it is by: an author, or "you" / "claude" in a session. */ by?: string }
export type TimelineRecord = EvidenceRecord & { citation: Citation; redactions: number }
export type DrillQuestion = Pick<Question, 'id' | 'kind' | 'area' | 'prompt' | 'card'> & Partial<Pick<Question, 'expected' | 'evidence'>>
export type DrillView = { id: string; change: string; board: string; startedAt: number; finishedAt: number | null; readiness: number | null; questions: DrillQuestion[]; answers: Array<{ question: string; answer: string; grade: Grade; at: number }> }
export type DefenseState = { enabled: boolean; standings: AreaStanding[]; questions: QuestionStanding[]; readiness: number; drills: Array<{ id: string; startedAt: number; finishedAt: number | null; readiness: number | null; questions: number; answered: number }> }
export type SessionSummary = { sessionId: string; title: string; gitBranch?: string; cwd?: string; startedAt: number; endedAt: number; messages: number }

export type History = { canUndo: boolean; canRedo: boolean }
/** A board as the page shows it: items, undo state, proposals waiting, and open comment threads. */
export type BoardView = { board: Board; history: History; proposals: Proposal[]; comments: Thread[] }
export type BoardSummary = Omit<Board, 'items'> & { counts: Record<string, number>; pending: number }

const token = document.querySelector<HTMLMetaElement>('meta[name="cdb-token"]')?.content ?? ''

export class ApiError extends Error {}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', 'x-cdb-token': token, ...(init.headers ?? {}) }
  })
  const body = await res.json().catch(() => ({}))
  if (res.status === 401) reloadForToken()
  if (!res.ok) throw new ApiError((body as { error?: string }).error ?? `request failed (${res.status})`)
  sessionStorage.removeItem(RELOADED)
  return body as T
}

const RELOADED = 'cdb-reloaded-for-token'

/** The server makes a new token each launch: a page left open across a restart reloads once to get it. */
function reloadForToken(): void {
  if (sessionStorage.getItem(RELOADED)) return
  sessionStorage.setItem(RELOADED, '1')
  location.reload()
}

const post = <T>(path: string, body?: unknown, signal?: AbortSignal) =>
  call<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body), signal })

export const api = {
  hasToken: () => token.length > 0,
  boards: () => call<{ boards: BoardSummary[] }>('/boards').then(r => r.boards),
  /** Build (or rebuild) the demo board; returns its id. */
  demo: () => post<{ change: string; board: string }>('/demo', {}),
  board: (id: string) => call<BoardView>(`/boards/${id}`),
  create: (name: string) => post<BoardView>('/boards', { name }),
  fromPlan: (description: string, layout: Layout | undefined, signal: AbortSignal) => post<BoardView>('/boards/from-plan', { description, layout }, signal),
  rename: (id: string, name: string) => call<BoardView>(`/boards/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  remove: (id: string) => call<{ ok: true }>(`/boards/${id}`, { method: 'DELETE' }),
  apply: (id: string, changes: Change[], options: { undoable?: boolean; label?: string } = {}) =>
    post<BoardView & { ids: string[] }>(`/boards/${id}/changes`, { changes, ...options }),
  undo: (id: string) => post<BoardView & { done: boolean; skipped: number }>(`/boards/${id}/undo`),
  redo: (id: string) => post<BoardView & { done: boolean; skipped: number }>(`/boards/${id}/redo`),
  accept: (itemId: string) => post<BoardView>(`/proposal-items/${itemId}/accept`),
  skip: (itemId: string) => post<{ ok: true }>(`/proposal-items/${itemId}/skip`),
  takeBack: (itemId: string) => post<BoardView>(`/proposal-items/${itemId}/take-back`),

  // Comments. A comment that mentions @claude comes back with the job answering it.
  comment: (boardId: string, item: string | null, text: string) => post<{ thread: Thread; job?: Job }>(`/boards/${boardId}/comments`, { item, text }),
  reply: (threadId: string, text: string) => post<{ thread: Thread; job?: Job }>(`/comment-threads/${threadId}/replies`, { text }),
  resolveThread: (threadId: string, resolved: boolean) => post<{ thread: Thread }>(`/comment-threads/${threadId}/resolve`, { resolved }),
  /** Start a thread pinned to a spot on the board, and move a pin. */
  pin: (boardId: string, at: Point, text: string) => post<{ thread: Thread; job?: Job }>(`/boards/${boardId}/comments`, { at, text }),
  movePin: (threadId: string, at: Point) => post<{ thread: Thread }>(`/comment-threads/${threadId}/move`, at),

  // Changes and evidence
  changes: () => call<{ changes: ChangeSummary[] }>('/changes').then(r => r.changes),
  change: (id: string) => call<{ change: Work; jobs: Job[] } & DefenseState>(`/changes/${id}`),
  createChange: (name: string, scope: ChangeScope) => post<{ change: Work }>('/changes', { name, scope }).then(r => r.change),
  updateChange: (id: string, fields: { name?: string; scope?: ChangeScope }) => call<{ change: Work }>(`/changes/${id}`, { method: 'PATCH', body: JSON.stringify(fields) }).then(r => r.change),
  deleteChange: (id: string) => call<{ ok: true }>(`/changes/${id}`, { method: 'DELETE' }),
  /** Create a change and start its work: collect, then explain unless `explain` is false. */
  quickChange: (name: string, scope: ChangeScope, explain: boolean) => post<{ change: Work; job: Job }>('/changes/quick', { name, scope, explain }),
  /** Read the one box (a PR link, #298, a branch, a range) against a picked folder. */
  resolveWhat: (text: string, repo: string | undefined, signal?: AbortSignal) => post<Resolved>('/quick/resolve', { text, repo }, signal),
  repos: (refresh = false) => call<{ repos: LocalRepo[] }>(`/repos${refresh ? '?refresh=1' : ''}`).then(r => r.repos),
  collect: (id: string) => post<{ job: Job }>(`/changes/${id}/collect`).then(r => r.job),
  timeline: (id: string, query: { source?: string[]; q?: string; limit?: number; offset?: number }) => {
    const params = new URLSearchParams()
    if (query.source?.length) params.set('source', query.source.join(','))
    if (query.q) params.set('q', query.q)
    params.set('limit', String(query.limit ?? 200))
    params.set('offset', String(query.offset ?? 0))
    return call<{ total: number; records: TimelineRecord[] }>(`/changes/${id}/timeline?${params}`)
  },
  whatHappened: (id: string) => post<{ job: Job }>(`/changes/${id}/what-happened`, {}).then(r => r.job),
  stack: (id: string) => call<Stack & { prs: StackPr[] }>(`/changes/${id}/stack`),
  explainStack: (id: string) => post<{ job: Job }>(`/changes/${id}/stack`).then(r => r.job),
  sessions: (repo?: string, since?: string, until?: string) => {
    const params = new URLSearchParams()
    if (repo) params.set('repo', repo)
    if (since) params.set('since', since)
    if (until) params.set('until', until)
    return call<{ sessions: SessionSummary[] }>(`/sessions?${params}`).then(r => r.sessions)
  },
  addTranscript: (name: string, text: string) => post<{ transcript: { id: string; name: string; redactions: number; chars: number } }>('/transcripts', { name, text }).then(r => r.transcript),
  repo: (path: string) => call<{ ok: boolean; error?: string; root?: string; github?: string | null; branches?: string[] }>(`/repo?path=${encodeURIComponent(path)}`),

  // Citations and exports
  citations: (boardId: string) => call<{ citations: Record<string, CitationInfo>; change: Work | null }>(`/boards/${boardId}/citations`),
  download: async (path: string) => {
    const res = await fetch(`/api${path}`, { headers: { 'x-cdb-token': token } })
    if (!res.ok) throw new ApiError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'download failed')
    const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'export'
    const url = URL.createObjectURL(await res.blob())
    const a = Object.assign(document.createElement('a'), { href: url, download: name })
    document.body.append(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  },

  // Defense
  defense: (changeId: string) => call<DefenseState>(`/changes/${changeId}/defense`),
  setReadiness: (changeId: string, enabled: boolean) => post<DefenseState>(`/changes/${changeId}/readiness`, { enabled }),
  answers: (changeId: string) => call<{ answers: AnswerKey }>(`/changes/${changeId}/answers`).then(r => r.answers),
  briefPage: (changeId: string) => call<{ page: string }>(`/changes/${changeId}/brief?format=html&view=1`).then(r => r.page),
  studied: (changeId: string, records: string[]) => post<{ marked: number }>(`/changes/${changeId}/studied`, { records }),
  startDrill: (changeId: string, count: number) => post<{ drill: DrillView }>(`/changes/${changeId}/drills`, { count }).then(r => r.drill),
  drill: (id: string) => call<{ drill: DrillView }>(`/drills/${id}`).then(r => r.drill),
  answer: (drillId: string, question: string, answer: string, signal?: AbortSignal, followUp?: string) =>
    post<{ grade: Grade; question: Question; drill: DrillView }>(`/drills/${drillId}/answers`, { question, answer, followUp }, signal),
  deleteDrill: (id: string) => call<{ ok: true }>(`/drills/${id}`, { method: 'DELETE' }),
  finishDrill: (drillId: string) => post<{ readiness: number; standings: AreaStanding[]; drill: DrillView }>(`/drills/${drillId}/finish`),

  // Agents
  hand: (boardId: string, item: string) => post<{ job: Job }>(`/boards/${boardId}/hand`, { item }).then(r => r.job),
  ask: (boardId: string, question: string, ids: string[]) => post<{ job: Job }>(`/boards/${boardId}/ask`, { question, ids }).then(r => r.job),
  suggestGroups: (boardId: string) => post<{ job: Job }>(`/boards/${boardId}/group-suggestions`).then(r => r.job),
  runRoute: (boardId: string) => post<{ job: Job }>(`/boards/${boardId}/run-route`).then(r => r.job),
  jobs: (filter: { board?: string; change?: string }) => {
    const params = new URLSearchParams(Object.entries(filter).filter(([, v]) => v) as [string, string][])
    return call<{ jobs: Job[] }>(`/jobs?${params}`).then(r => r.jobs)
  },
  stopJob: (id: string) => post<{ stopped: boolean }>(`/jobs/${id}/stop`)
}

/** Calls `onChange` whenever anything is written to the board database, by this page or a chat. */
export function watchChanges(onChange: () => void): () => void {
  let source: EventSource | null = null
  let retry: number | undefined
  let first = true
  const open = () => {
    source = new EventSource(`/api/events?token=${encodeURIComponent(token)}`)
    source.addEventListener('clock', () => {
      if (first) first = false
      else onChange()
    })
    source.onerror = () => {
      source?.close()
      first = true
      // Back after a restart? A cheap call finds out, and reloads the page if the token changed.
      retry = window.setTimeout(() => {
        void api.boards().catch(() => undefined)
        open()
      }, 2000)
    }
  }
  open()
  return () => {
    source?.close()
    window.clearTimeout(retry)
  }
}
