import { useCallback, useEffect, useRef, useState } from 'react'
import { Switch } from './switch.tsx'
import { api, type AnswerKey, type CitationInfo, type DefenseState, type DrillView, type Grade } from './api.ts'

const KIND = {
  how_it_works: 'How does it work?',
  why_not: 'Why X and not Y?',
  hostile: 'What if this actor is hostile?',
  data_structure: 'What data structure, and why?',
  where_fails: 'Where does it fail?',
  what_breaks: 'Where does it fail?',
  data_flow: 'How does it work?',
  why_touched: 'Why is this touched?',
  risk: 'Where does it fail?'
} as const
const STATUS = { defended: 'Defended', shaky: 'Shaky', cant_explain: "Can't explain", unasked: 'Not asked yet' } as const

/** How many questions a new test asks; remembered on this device. */
const COUNT_KEY = 'cdb.questions'
const savedCount = () => {
  try {
    const n = Number(localStorage.getItem(COUNT_KEY))
    return [3, 6, 10].includes(n) ? n : 6
  } catch {
    return 6
  }
}

/**
 * Readiness: where you stand on a change, and a test you turn on when you want one. Studying is
 * the default: the board stays open and nothing resumes by itself. Turning test mode on hides the
 * board's answers and asks questions graded against the evidence; turning it off (here, in the top
 * bar, or with Esc) leaves at once. Every answer counts as soon as it is graded, and unanswered
 * questions wait for "Continue".
 */
export function DefensePanel({
  changeId,
  refreshKey,
  citations,
  testing,
  onTesting,
  enabled,
  onEnabled,
  onError,
  onOpenCitation,
  onOpenBrief
}: {
  changeId: string
  refreshKey: number
  citations: Record<string, CitationInfo>
  testing: boolean
  onTesting: (on: boolean) => void
  /** Readiness tracked for this change; off, the tab explains and offers to turn it on. */
  enabled: boolean
  onEnabled: (on: boolean) => void
  onError: (text: string) => void
  onOpenCitation: (info: CitationInfo) => void
  onOpenBrief: () => void
}) {
  const [state, setState] = useState<DefenseState | null>(null)
  const [drill, setDrill] = useState<DrillView | null>(null)
  const [index, setIndex] = useState(0)
  const [answer, setAnswer] = useState('')
  const [grading, setGrading] = useState<AbortController | null>(null)
  const [grade, setGrade] = useState<{ grade: Grade; expected?: string } | null>(null)
  /** The follow-up a tough reviewer asked, while it is being answered. */
  const [followUp, setFollowUp] = useState<string | null>(null)
  const [count, setCount] = useState(savedCount)
  const box = useRef<HTMLTextAreaElement>(null)
  const fail = useCallback((e: unknown) => onError(e instanceof Error ? e.message : String(e)), [onError])

  const load = useCallback(() => api.defense(changeId).then(setState, fail), [changeId, fail])
  useEffect(() => void load(), [load, refreshKey])

  const paused = state?.drills.find(d => d.finishedAt === null && d.answered < d.questions) ?? null
  const focus = () => window.setTimeout(() => box.current?.focus(), 50)
  const firstOpen = (d: DrillView) => Math.max(0, d.questions.findIndex(q => !d.answers.some(a => a.question === q.id)))

  const start = useCallback(async () => {
    try {
      const d = await api.startDrill(changeId, count)
      setDrill(d)
      setIndex(0)
      focus()
    } catch (e) {
      fail(e)
      onTesting(false)
    }
  }, [changeId, count, fail, onTesting])

  const resume = async (id: string) => {
    try {
      const d = await api.drill(id)
      setDrill(d)
      setIndex(firstOpen(d))
      focus()
    } catch (e) {
      fail(e)
    }
  }

  // Test mode on: pick up the choice (continue or new) or start straight away. Off: leave at once.
  const started = useRef(false)
  useEffect(() => {
    if (!testing) {
      started.current = false
      grading?.abort()
      setDrill(null)
      setGrade(null)
      setFollowUp(null)
      setAnswer('')
      void load()
      return
    }
    if (drill || started.current || !state || paused) return
    started.current = true
    void start()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [testing, state])

  const submit = async () => {
    if (!drill || grading) return
    const question = drill.questions[index]!
    const abort = new AbortController()
    setGrading(abort)
    try {
      const result = await api.answer(drill.id, question.id, answer, abort.signal, followUp ?? undefined)
      setDrill(result.drill)
      setFollowUp(null)
      setGrade({ grade: result.grade, expected: result.question.expected })
    } catch (e) {
      if (!abort.signal.aborted) fail(e)
    } finally {
      setGrading(null)
    }
  }

  /** Answer the reviewer's follow-up: graded as another try at the same question. */
  const takeFollowUp = (text: string) => {
    setFollowUp(text)
    setGrade(null)
    setAnswer('')
    focus()
  }

  const next = () => {
    if (!drill) return
    setGrade(null)
    setFollowUp(null)
    setAnswer('')
    setIndex(firstOpen(drill))
    focus()
  }

  const pickCount = (n: number) => {
    setCount(n)
    try {
      localStorage.setItem(COUNT_KEY, String(n))
    } catch {
      // Not remembered on this device; the choice still applies now.
    }
  }

  if (!state) return <p className="panel-note">Loading…</p>

  // --- test mode ---------------------------------------------------------------------------------
  if (testing) {
    const head = (
      <div className="test-head">
        <span className="panel-note">{drill ? `Test · question ${Math.min(index + 1, drill.questions.length)} of ${drill.questions.length}` : 'Test'}</span>
        <button className="btn" data-size="sm" data-variant="quiet" onClick={() => onTesting(false)} title="Esc. Answers so far are kept">
          Stop testing
        </button>
      </div>
    )
    if (!drill) {
      return (
        <>
          {head}
          {paused ? (
            <div className="question">
              <div className="question-prompt">Pick up where you left off?</div>
              <p className="panel-note">
                {paused.answered} of {paused.questions} answered on {new Date(paused.startedAt).toLocaleDateString()}. Those answers already count.
              </p>
              <div className="proposal-actions">
                <button className="btn" data-variant="primary" onClick={() => void resume(paused.id)}>
                  Continue ({paused.questions - paused.answered} left)
                </button>
                <button className="btn" onClick={() => void start()}>New test</button>
              </div>
            </div>
          ) : (
            <p className="panel-note">Picking the questions…</p>
          )}
        </>
      )
    }
    const done = drill.questions.every(q => drill.answers.some(a => a.question === q.id))
    const question = drill.questions[index]
    return (
      <>
        {head}
        {question && (
          <div className="question">
            <span className="chip">{KIND[question.kind]} · {question.area}</span>
            <div className="question-prompt">{question.prompt}</div>
            {followUp && !grade && <div className="question-prompt" style={{ color: 'var(--accent)' }}>Follow-up: {followUp}</div>}
            {!grade ? (
              <>
                <textarea
                  ref={box}
                  className="field"
                  value={answer}
                  onChange={e => setAnswer(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && void submit()}
                  placeholder="Explain it as you would at a whiteboard. Saying you don't know is fine."
                  disabled={Boolean(grading)}
                  aria-label="Your answer"
                />
                <div className="proposal-actions">
                  <button className="btn" data-variant="primary" disabled={Boolean(grading)} onClick={() => void submit()} title="Cmd Enter">
                    {grading ? 'Grading…' : 'Answer'}
                  </button>
                  {grading ? (
                    <button className="btn" onClick={() => grading.abort()}>Stop</button>
                  ) : (
                    <button className="btn" data-variant="quiet" onClick={() => { setAnswer("I don't know"); window.setTimeout(() => void submit(), 0) }}>
                      I don't know
                    </button>
                  )}
                </div>
              </>
            ) : (
              <>
                <GradeView grade={grade.grade} expected={grade.expected} citations={citations} onOpenCitation={onOpenCitation} />
                <div className="proposal-actions">
                  {done ? (
                    <button className="btn" data-variant="primary" onClick={() => onTesting(false)}>
                      Done: see where you stand
                    </button>
                  ) : (
                    <button className="btn" data-variant="primary" onClick={next}>Next question</button>
                  )}
                  {grade.grade.followUp && (
                    <button className="btn" onClick={() => takeFollowUp(grade.grade.followUp!)} title="A tougher question on the same point; graded as another try">
                      Answer the follow-up
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        )}
        <p className="panel-note">The board's answers are hidden while you test. Each answer counts as soon as it is graded.</p>
      </>
    )
  }

  const toggle = (
    <Switch
      on={enabled}
      onChange={onEnabled}
      label={enabled ? 'Readiness is on' : 'Readiness is off'}
      note={enabled ? "Scores and defended / shaky / can't-explain marks show on the board and in the brief." : 'The board and the brief only explain. Turn it on to track how well you can explain this change.'}
    />
  )

  // --- readiness off: what it is, and two ways to turn it on -------------------------------------
  if (!enabled) {
    return (
      <>
        {toggle}
        <p className="panel-note">With readiness on, you test yourself on the five whiteboard questions with the board's answers hidden. Each answer is graded on reasons, not recall, and marks the board so you see what to re-read.</p>
        <div className="proposal-actions">
          <button className="btn" data-variant="primary" onClick={() => onTesting(true)} title="Turns readiness on and starts a test">
            Test yourself
          </button>
        </div>
      </>
    )
  }

  // --- studying (the default) -------------------------------------------------------------------
  return (
    <>
      {toggle}
      <div className="meter" aria-label={`Readiness ${state.readiness} percent`}>
        <span className="panel-note">Readiness</span>
        <span className="meter-value">{state.readiness}%</span>
        <div className="meter-bar"><div className="meter-fill" style={{ width: `${state.readiness}%` }} /></div>
      </div>
      {state.questions.length > 0 && (
        <section className="scorecard" aria-label="The whiteboard test">
          {state.questions.map(q => (
            <div key={q.kind} className="score-row" data-available={q.available || undefined} title={q.available ? undefined : 'The board has nothing to ask this from yet'}>
              <span>{q.ask}</span>
              <span className="status-word" data-status={q.status}>{q.available ? STATUS[q.status] : 'Not on the board'}</span>
            </div>
          ))}
        </section>
      )}
      <div className="proposal-actions">
        <button className="btn" data-variant="primary" onClick={() => onTesting(true)} title="Hide the board's answers and answer questions from memory">
          {paused ? `Test yourself (${paused.questions - paused.answered} left)` : 'Test yourself'}
        </button>
        <button className="btn" onClick={onOpenBrief} title="Where you stand, the answers to the five questions, and what to re-read">
          Open the brief
        </button>
      </div>
      <StudyList changeId={changeId} refreshKey={refreshKey} limit={3} onError={onError} onOpenCitation={onOpenCitation} />
      <details className="more">
        <summary>More</summary>
        <div className="more-body">
          <label className="form-row">
            <span className="panel-note">Questions per test</span>
            <select className="field" style={{ width: 'auto' }} value={count} onChange={e => pickCount(Number(e.target.value))}>
              {[3, 6, 10].map(n => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          {state.standings.length > 0 && (
            <section style={{ display: 'flex', flexDirection: 'column', gap: 'var(--s-1)' }}>
              <h2>Areas</h2>
              {state.standings.map(s => (
                <div key={s.area} className="score-row" data-available>
                  <span style={{ overflowWrap: 'anywhere' }}>{s.area}</span>
                  <span className="status-word" data-status={s.status}>{STATUS[s.status]}</span>
                </div>
              ))}
            </section>
          )}
          <button className="btn" onClick={() => void api.download(`/changes/${changeId}/brief?format=html`).catch(e => onError(e.message))}>Download the brief</button>
          {state.drills.length > 0 && (
            <section style={{ display: 'flex', flexDirection: 'column', gap: 'var(--s-1)' }}>
              <h2>Past tests</h2>
              {state.drills.map(d => (
                <div key={d.id} className="proposal-why" style={{ display: 'flex', alignItems: 'center', gap: 'var(--s-2)' }}>
                  <span style={{ flex: 1 }}>
                    {new Date(d.startedAt).toLocaleString()} · {d.answered}/{d.questions} answered{d.readiness !== null ? ` · ${d.readiness}%` : ' · paused'}
                  </span>
                  <button
                    className="btn"
                    data-size="sm"
                    data-variant="quiet"
                    onClick={() => window.confirm('Delete this test and its answers? Readiness is worked out again without it.') && void api.deleteDrill(d.id).then(load, e => onError(e.message))}
                  >
                    Delete
                  </button>
                </div>
              ))}
            </section>
          )}
        </div>
      </details>
    </>
  )
}

function GradeView({ grade, expected, citations, onOpenCitation }: { grade: Grade; expected?: string; citations: Record<string, CitationInfo>; onOpenCitation: (c: CitationInfo) => void }) {
  const list = (title: string, items: string[]) =>
    items.length ? (
      <div>
        <strong>{title}</strong>
        <ul>{items.map(i => <li key={i}>{i}</li>)}</ul>
      </div>
    ) : null
  const study = grade.study.map(id => citations[id]).filter((c): c is CitationInfo => Boolean(c))
  return (
    <div className="grade">
      <div>
        <span className="status-word" data-status={grade.verdict}>{STATUS[grade.verdict]}</span> · {Math.round(grade.score * 100)}%
      </div>
      {grade.feedback && <div>{grade.feedback}</div>}
      {list('You covered', grade.covered)}
      {list('You missed', grade.missed)}
      {list('The evidence says otherwise', grade.wrong)}
      {grade.redFlags?.length ? (
        <div style={{ color: 'var(--danger)' }}>
          <strong>Red flag</strong>
          <ul>{grade.redFlags.map(f => <li key={f}>{f}</li>)}</ul>
        </div>
      ) : null}
      {study.length > 0 && (
        <div>
          <strong>Re-read</strong>
          <div className="cite-set" style={{ padding: 'var(--s-1) 0', border: 0 }}>
            {study.map((c, i) => (
              <button key={i} className="cite" title={c.title} onClick={() => onOpenCitation(c)}>{c.label}</button>
            ))}
          </div>
        </div>
      )}
      {expected && (
        <details>
          <summary>What the board says</summary>
          <div className="proposal-detail">{expected}</div>
        </details>
      )}
    </div>
  )
}

/** What to re-read before the review; opening an item counts it as read. */
function StudyList({ changeId, refreshKey, limit, onError, onOpenCitation }: { changeId: string; refreshKey: number; limit?: number; onError: (text: string) => void; onOpenCitation: (info: CitationInfo) => void }) {
  const [key, setKey] = useState<AnswerKey | null>(null)
  const [all, setAll] = useState(false)
  useEffect(() => {
    let live = true
    void api.answers(changeId).then(k => live && setKey(k), () => live && setKey(null))
    return () => {
      live = false
    }
  }, [changeId, refreshKey])
  if (!key || key.study.items.length === 0) return null
  const open = (id: string) => {
    const c = key.study.items.find(i => i.id === id)!
    onOpenCitation(c as unknown as CitationInfo)
    void api.studied(changeId, [id]).catch(e => onError(e.message))
    setKey({ ...key, study: { items: key.study.items.map(i => (i.id === id ? { ...i, studied: true } : i)), studied: key.study.studied + (c.studied ? 0 : 1) } })
  }
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 'var(--s-1)' }} aria-label="Re-read before the review">
      <h2>Re-read next ({key.study.studied}/{key.study.items.length} read)</h2>
      {/* Unread first; the first few on the surface, the rest one click away. */}
      {[...key.study.items].sort((a, b) => Number(a.studied) - Number(b.studied)).slice(0, all || !limit ? undefined : limit).map(c => (
        <button key={c.id} className="menu-item" style={{ justifyContent: 'flex-start' }} onClick={() => open(c.id)} title={c.title}>
          <span aria-hidden="true">{c.studied ? '✓' : '○'}</span>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            <code>{c.label}</code> {c.title}
          </span>
        </button>
      ))}
      {limit && !all && key.study.items.length > limit && (
        <button className="btn" data-size="sm" data-variant="quiet" onClick={() => setAll(true)}>Show all {key.study.items.length}</button>
      )}
    </section>
  )
}
