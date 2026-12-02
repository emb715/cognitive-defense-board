import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { api, type BoardSummary, type ChangeScope, type ChangeSummary, type Job, type SessionSummary, type Stack, type StackPr, type TimelineRecord, type Work } from './api.ts'
import { JobStrip } from './jobs.tsx'

const SOURCES = [
  { id: 'claude-code', label: 'Sessions' },
  { id: 'transcript', label: 'Transcripts' },
  { id: 'git', label: 'Git' },
  { id: 'github', label: 'GitHub' },
  { id: 'plan-board', label: 'Plan' }
] as const

const when = (at: number) => new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

/** The parts of a scope, as short chips. */
export function scopeChips(scope: ChangeScope): string[] {
  return [
    scope.repo && `repo ${scope.repo.split('/').slice(-2).join('/')}`,
    scope.commits?.range && `commits ${scope.commits.range}`,
    scope.commits?.shas?.length && `${scope.commits.shas.length} commits`,
    scope.branch && `branch ${scope.branch.name}${scope.branch.base ? ` vs ${scope.branch.base}` : ''}`,
    scope.prs?.length && `PRs ${scope.prs.map(n => `#${n}`).join(' ')}`,
    (scope.since || scope.until) && `${scope.since ?? '…'} → ${scope.until ?? 'now'}`,
    scope.sessions?.length && `${scope.sessions.length} session${scope.sessions.length > 1 ? 's' : ''}`,
    scope.transcripts?.length && `${scope.transcripts.length} transcript${scope.transcripts.length > 1 ? 's' : ''}`,
    scope.planBoard && 'plan board',
    scope.paths?.length && `paths ${scope.paths.join(', ')}`
  ].filter((x): x is string => typeof x === 'string')
}

// --- new change ----------------------------------------------------------------------------------

export function NewChangeDialog({ open, boards, onClose, onCreated }: { open: boolean; boards: BoardSummary[]; onClose: () => void; onCreated: (change: Work) => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [name, setName] = useState('')
  const [repo, setRepo] = useState('')
  const [repoInfo, setRepoInfo] = useState<{ ok: boolean; error?: string; github?: string | null; branches?: string[] } | null>(null)
  const [range, setRange] = useState('')
  const [branch, setBranch] = useState('')
  const [prs, setPrs] = useState('')
  const [since, setSince] = useState('')
  const [until, setUntil] = useState('')
  const [sessions, setSessions] = useState<SessionSummary[]>([])
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [paste, setPaste] = useState('')
  const [planBoard, setPlanBoard] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const dialog = ref.current
    if (open && dialog && !dialog.open) dialog.showModal()
    if (!open && dialog?.open) dialog.close()
  }, [open])

  // Check the repo and list its sessions as the person types.
  useEffect(() => {
    if (!repo.startsWith('/')) {
      setRepoInfo(null)
      return
    }
    const timer = window.setTimeout(() => {
      void api.repo(repo).then(setRepoInfo, () => setRepoInfo({ ok: false, error: 'Could not read that folder.' }))
    }, 400)
    return () => window.clearTimeout(timer)
  }, [repo])

  useEffect(() => {
    if (!open) return
    // A typed repo lists only its own sessions, and only once it is known to be a repo.
    if (repo.trim() && !repoInfo?.ok) {
      setSessions([])
      return
    }
    let live = true
    const timer = window.setTimeout(() => {
      void api.sessions(repo.trim() || undefined, since || undefined, until || undefined).then(
        list => live && setSessions(list),
        () => live && setSessions([])
      )
    }, 300)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [open, repo, repoInfo?.ok, since, until])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const transcripts: string[] = []
      if (paste.trim()) transcripts.push((await api.addTranscript(`${name || 'Pasted'} transcript`, paste)).id)
      const scope: ChangeScope = {
        repo: repo.trim() || undefined,
        commits: range.trim() ? { range: range.trim() } : undefined,
        branch: branch ? { name: branch } : undefined,
        prs: prs.split(/[\s,#]+/).map(Number).filter(n => Number.isInteger(n) && n > 0),
        since: since || undefined,
        until: until || undefined,
        sessions: [...picked],
        transcripts,
        planBoard: planBoard || undefined
      }
      const change = await api.createChange(name || 'Untitled change', scope)
      onCreated(change)
      setName('')
      setPaste('')
      setPicked(new Set())
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <dialog ref={ref} className="dialog" style={{ width: 'min(720px, calc(100vw - 32px))' }} onCancel={e => (e.preventDefault(), onClose())} aria-labelledby="change-title">
      <form onSubmit={submit}>
        <h2 id="change-title">Explain a piece of finished work</h2>
        <p>Say what it covers: any mix of sessions, commits, a branch, PRs, dates, pasted transcripts and the plan. Collecting reads it all locally; nothing calls a model until you ask.</p>
        <label className="form-row">
          <span>Name</span>
          <input className="field" value={name} onChange={e => setName(e.target.value)} placeholder="Global quests in the server" required />
        </label>
        <label className="form-row">
          <span>Repository (absolute path)</span>
          <input className="field" value={repo} onChange={e => setRepo(e.target.value)} placeholder="/Users/you/projects/ao-next" spellCheck={false} />
          {repoInfo && <small style={{ color: repoInfo.ok ? 'var(--ok)' : 'var(--danger)' }}>{repoInfo.ok ? `Git repository${repoInfo.github ? ` · GitHub ${repoInfo.github}` : ' · no GitHub remote'}` : repoInfo.error}</small>}
        </label>
        <div className="form-pair">
          <label className="form-row">
            <span>Commit range</span>
            <input className="field" value={range} onChange={e => setRange(e.target.value)} placeholder="abc123..def456" spellCheck={false} />
          </label>
          <label className="form-row">
            <span>Branch (its commits not on the default branch)</span>
            <select className="field" value={branch} onChange={e => setBranch(e.target.value)} disabled={!repoInfo?.ok}>
              <option value="">None</option>
              {repoInfo?.branches?.map(b => <option key={b}>{b}</option>)}
            </select>
          </label>
        </div>
        <div className="form-pair">
          <label className="form-row">
            <span>From</span>
            <input className="field" type="date" value={since} onChange={e => setSince(e.target.value)} />
          </label>
          <label className="form-row">
            <span>To</span>
            <input className="field" type="date" value={until} onChange={e => setUntil(e.target.value)} />
          </label>
        </div>
        <label className="form-row">
          <span>Pull requests</span>
          <input className="field" value={prs} onChange={e => setPrs(e.target.value)} placeholder="#298 #304" />
        </label>
        <div className="form-row">
          <span>Claude Code sessions on this computer{sessions.length ? ` (${sessions.length})` : ''}</span>
          <div className="pick-list" role="group" aria-label="Sessions">
            {sessions.length === 0 && <small style={{ padding: 'var(--s-2)', display: 'block' }}>None found for this repository and dates. Sessions from Claude on the web can be pasted below.</small>}
            {sessions.map(s => (
              <label key={s.sessionId}>
                <input type="checkbox" checked={picked.has(s.sessionId)} onChange={e => setPicked(p => { const n = new Set(p); if (e.target.checked) n.add(s.sessionId); else n.delete(s.sessionId); return n })} />
                <span style={{ flex: 1 }}>
                  {s.title}
                  <br />
                  <small>{when(s.startedAt)} · {s.messages} messages{s.gitBranch ? ` · ${s.gitBranch}` : ''}</small>
                </span>
              </label>
            ))}
          </div>
        </div>
        <label className="form-row">
          <span>Pasted or exported transcript (optional; secrets are stripped before it is stored)</span>
          <textarea className="field" value={paste} onChange={e => setPaste(e.target.value)} placeholder={'User: …\nClaude: …   or a Claude.ai export (JSON)'} style={{ minHeight: 80 }} />
        </label>
        <label className="form-row">
          <span>The plan it started from</span>
          <select className="field" value={planBoard} onChange={e => setPlanBoard(e.target.value)}>
            <option value="">None</option>
            {boards.filter(b => !b.name.startsWith('What happened')).map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
        {error && <p style={{ color: 'var(--danger)' }}>{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn" data-variant="quiet" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn" data-variant="primary" disabled={busy}>{busy ? 'Saving…' : 'Create'}</button>
        </div>
      </form>
    </dialog>
  )
}

// --- one change ----------------------------------------------------------------------------------

export function ChangePage({ id, refreshKey, onOpenBoard, onError }: { id: string; refreshKey: number; onOpenBoard: (id: string) => void; onError: (text: string) => void }) {
  const [state, setState] = useState<Awaited<ReturnType<typeof api.change>> | null>(null)
  const [records, setRecords] = useState<TimelineRecord[]>([])
  const [total, setTotal] = useState(0)
  const [sources, setSources] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [stack, setStack] = useState<(Stack & { prs: StackPr[] }) | null>(null)

  const load = useCallback(async () => {
    try {
      setState(await api.change(id))
      // Best effort: the page works without the stack.
      setStack(await api.stack(id).catch(() => null))
      const page = await api.timeline(id, { source: [...sources], q: query, limit: 300 })
      setRecords(page.records)
      setTotal(page.total)
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    }
  }, [id, sources, query, onError])

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), query ? 250 : 0)
    return () => window.clearTimeout(timer)
  }, [load, refreshKey, query])

  const more = async () => {
    const page = await api.timeline(id, { source: [...sources], q: query, limit: 300, offset: records.length })
    setRecords(r => [...r, ...page.records])
  }

  const days = useMemo(() => {
    const groups: Array<{ day: string; records: TimelineRecord[] }> = []
    for (const r of records) {
      const day = new Date(r.at).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
      if (groups.at(-1)?.day !== day) groups.push({ day, records: [] })
      groups.at(-1)!.records.push(r)
    }
    return groups
  }, [records])

  if (!state) return <div className="page"><div className="page-inner">Loading…</div></div>
  const { change, jobs } = state
  const running = (kind: Job['kind']) => jobs.some(j => j.kind === kind && j.state === 'running')
  const start = async (work: () => Promise<unknown>) => {
    try {
      await work()
      await load()
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div className="page">
      <div className="page-inner">
        <JobStrip jobs={jobs} />
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--s-3)' }}>
          <div style={{ flex: 1 }}>
            <h1>{change.name}</h1>
            <div className="scope-line" style={{ marginTop: 'var(--s-2)' }}>
              {scopeChips(change.scope).map(c => <span key={c} className="chip">{c}</span>)}
            </div>
          </div>
          <button className="btn" disabled={running('collect')} onClick={() => void start(() => api.collect(id))}>
            {running('collect') ? 'Collecting…' : change.collectedAt ? 'Collect again' : 'Collect evidence'}
          </button>
          <button
            className="btn"
            data-variant="primary"
            disabled={!change.collectedAt || running('whathappened')}
            title="One model call over the collected evidence"
            onClick={() => void start(() => api.whatHappened(id))}
          >
            {running('whathappened') ? 'Explaining…' : change.board ? 'Explain again' : 'Explain what happened'}
          </button>
          {change.board && <button className="btn" onClick={() => onOpenBoard(change.board!)}>Open board</button>}
          {stack && stack.prs.length >= 2 && (
            <button className="btn" disabled={running('stack')} title="One child board per PR, in dependency order, plus an overview" onClick={() => void start(() => api.explainStack(id))}>
              {running('stack') ? 'Explaining each PR…' : `Explain each PR (${stack.prs.length} model calls)`}
            </button>
          )}
        </div>

        {stack && stack.children.length > 0 && <StackList stack={stack} onOpenBoard={onOpenBoard} />}

        {change.collectedAt ? (
          <p className="panel-note">
            {total} records collected {when(change.collectedAt)}. {state.drills.length ? `Readiness ${state.readiness}% after ${state.drills.length} drill${state.drills.length > 1 ? 's' : ''}.` : ''}
          </p>
        ) : (
          <p className="panel-note">Nothing collected yet. Collecting reads the sessions, git history and GitHub this change covers, on this computer.</p>
        )}
        {change.warnings.length > 0 && (
          <ul className="warning-list">
            {change.warnings.map(w => <li key={w}>{w}</li>)}
          </ul>
        )}

        <div style={{ display: 'flex', gap: 'var(--s-2)', alignItems: 'center', flexWrap: 'wrap' }}>
          {SOURCES.map(s => (
            <button key={s.id} className="btn" data-size="sm" aria-pressed={sources.has(s.id)} style={sources.has(s.id) ? { borderColor: 'var(--accent)', color: 'var(--accent)' } : undefined} onClick={() => setSources(p => { const n = new Set(p); if (n.has(s.id)) n.delete(s.id); else n.add(s.id); return n })}>
              {s.label}
            </button>
          ))}
          <input className="field" style={{ maxWidth: 280, marginLeft: 'auto' }} value={query} onChange={e => setQuery(e.target.value)} placeholder="Search the evidence" aria-label="Search the evidence" />
        </div>

        <section aria-label="Timeline">
          {total === 0 && <p className="panel-note">The timeline fills in once evidence is collected.</p>}
          {days.map(d => (
            <div key={d.day}>
              <div className="day-label">{d.day}</div>
              {d.records.map(r => (
                <div key={r.id} className="record" data-source={r.source}>
                  <div>
                    <div className="record-head">
                      <button className="record-title" style={{ all: 'unset', cursor: r.text ? 'pointer' : 'default', fontWeight: 600, fontSize: 'var(--text-sm)' }} onClick={() => setOpen(p => { const n = new Set(p); if (n.has(r.id)) n.delete(r.id); else n.add(r.id); return n })}>
                        {r.title || r.kind}
                      </button>
                      {r.citation.href?.startsWith('https://') ? (
                        <a className="cite" href={r.citation.href} target="_blank" rel="noreferrer noopener">{r.citation.label}</a>
                      ) : (
                        <span className="cite" title={r.citation.open}>{r.citation.label}</span>
                      )}
                      {r.redactions > 0 && <span className="chip" title="Secrets were stripped from this record">{r.redactions} redacted</span>}
                    </div>
                    <div className="record-meta">{when(r.at)} · {r.kind.replace('_', ' ')}</div>
                    {open.has(r.id) && r.text && <div className="record-text">{r.text}</div>}
                  </div>
                </div>
              ))}
            </div>
          ))}
          {records.length < total && (
            <button className="btn" onClick={() => void more()} style={{ marginTop: 'var(--s-3)' }}>
              Show more ({total - records.length} left)
            </button>
          )}
        </section>
      </div>
    </div>
  )
}

/** The PRs of a stack in order, each with its board and change page, and the overview board. */
function StackList({ stack, onOpenBoard }: { stack: Stack & { prs: StackPr[] }; onOpenBoard: (id: string) => void }) {
  return (
    <section aria-label="PR stack">
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--s-2)' }}>
        <h2 style={{ flex: 1 }}>PR stack</h2>
        {stack.board && <button className="btn" data-size="sm" onClick={() => onOpenBoard(stack.board!)}>Open overview</button>}
      </div>
      {stack.children.map((c, i) => {
        const pr = stack.prs.find(p => p.number === c.pr)
        return (
          <div key={c.change} className="proposal">
            <span className="proposal-summary">{i + 1}. {c.name}</span>
            {pr && (
              <span className="scope-line">
                <span className="chip">{pr.base ?? '?'} → {pr.head ?? '?'}</span>
                {pr.mergedAt && <span className="chip">merged {pr.mergedAt.slice(0, 10)}</span>}
              </span>
            )}
            <span className="proposal-actions">
              {c.board ? <button className="btn" data-size="sm" onClick={() => onOpenBoard(c.board!)}>Open board</button> : <span className="proposal-why">No board yet</span>}
              <a className="btn" data-size="sm" href={`#/change/${c.change}`}>Change page</a>
            </span>
          </div>
        )
      })}
    </section>
  )
}

// --- all changes ---------------------------------------------------------------------------------

export function ChangesList({ changes, onOpen, onNew }: { changes: ChangeSummary[]; onOpen: (id: string) => void; onNew: () => void }) {
  return (
    <div className="page">
      <div className="page-inner">
        <div style={{ display: 'flex', alignItems: 'center' }}>
          <h1 style={{ flex: 1 }}>Changes</h1>
          <button className="btn" data-variant="primary" onClick={onNew}>Explain a piece of work</button>
        </div>
        <p className="panel-note">A change is finished work you want to be able to defend: sessions, commits, PRs and the plan, explained on a board with evidence for every card.</p>
        {changes.length === 0 && <p className="panel-note">None yet.</p>}
        {changes.map(c => (
          <button key={c.id} className="proposal" style={{ textAlign: 'left', cursor: 'pointer', font: 'inherit', color: 'inherit' }} onClick={() => onOpen(c.id)}>
            <span className="proposal-summary">{c.name}</span>
            <span className="scope-line">{scopeChips(c.scope).map(x => <span key={x} className="chip">{x}</span>)}</span>
            <span className="proposal-why">
              {Object.entries(c.counts).map(([k, v]) => `${v} ${k}`).join(' · ') || 'not collected yet'}
              {c.board ? ' · board ready' : ''}
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}
