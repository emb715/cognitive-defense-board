import { uid } from '../ids.ts'

export type JobKind = 'hand' | 'ask' | 'group' | 'route' | 'plan' | 'collect' | 'whathappened' | 'explain' | 'stack' | 'grade' | 'comment'
export type Job = {
  id: string
  kind: JobKind
  board?: string
  change?: string
  item?: string
  /** The comment thread an agent is answering. */
  thread?: string
  label: string
  state: 'running' | 'done' | 'failed' | 'stopped'
  detail?: string
  error?: string
  startedAt: number
  endedAt?: number
}

/**
 * Work that takes a while (agents, model calls, collecting evidence), run in the background so the
 * page stays responsive. Each job can be stopped. Kept in memory: a restart ends them all.
 */
export class Jobs {
  private readonly jobs = new Map<string, Job & { abort: AbortController }>()
  private readonly changed: () => void

  constructor(changed: () => void = () => {}) {
    this.changed = changed
  }

  start(kind: JobKind, label: string, scope: { board?: string; change?: string; item?: string; thread?: string }, work: (job: { signal: AbortSignal; update: (detail: string) => void }) => Promise<unknown>): Job {
    const abort = new AbortController()
    const job = { id: uid('j'), kind, label, state: 'running' as const, startedAt: Date.now(), abort, ...scope }
    this.jobs.set(job.id, job)
    this.prune()
    this.changed()
    const update = (detail: string) => {
      const j = this.jobs.get(job.id)
      if (j && j.state === 'running') {
        j.detail = detail.slice(0, 200)
        this.changed()
      }
    }
    void work({ signal: abort.signal, update }).then(
      () => this.end(job.id, abort.signal.aborted ? 'stopped' : 'done'),
      error => this.end(job.id, abort.signal.aborted ? 'stopped' : 'failed', error instanceof Error ? error.message : String(error))
    )
    return this.view(job)
  }

  private end(id: string, state: Job['state'], error?: string): void {
    const job = this.jobs.get(id)
    if (!job) return
    Object.assign(job, { state, error, endedAt: Date.now() })
    this.changed()
  }

  stop(id: string): boolean {
    const job = this.jobs.get(id)
    if (!job || job.state !== 'running') return false
    job.abort.abort()
    return true
  }

  list(filter: { board?: string; change?: string } = {}): Job[] {
    return [...this.jobs.values()]
      .filter(j => (!filter.board || j.board === filter.board) && (!filter.change || j.change === filter.change))
      .sort((a, b) => b.startedAt - a.startedAt)
      .map(j => this.view(j))
  }

  running(kind?: JobKind, scope: { board?: string; item?: string } = {}): Job | undefined {
    return this.list(scope).find(j => j.state === 'running' && (!kind || j.kind === kind) && (!scope.item || j.item === scope.item))
  }

  private view({ abort: _abort, ...job }: Job & { abort?: AbortController }): Job {
    return job
  }

  /** Keep the last 100 finished jobs. */
  private prune(): void {
    const finished = [...this.jobs.values()].filter(j => j.state !== 'running').sort((a, b) => b.startedAt - a.startedAt)
    for (const j of finished.slice(100)) this.jobs.delete(j.id)
  }
}
