import { useCallback, useEffect, useRef, useState } from 'react'
import { api, type CitationInfo, type DefenseState, type DrillView, type Grade } from './api.ts'

const KIND = { why_not: 'Why this, not that', what_breaks: 'What breaks', data_flow: 'Data flow', why_touched: 'Why touched', risk: 'Risk' } as const
const STATUS = { defended: 'Defended', shaky: 'Shaky', cant_explain: "Can't explain", unasked: 'Not asked yet' } as const

/**
 * Defense mode: Claude plays a tough reviewer. Questions come from the "What happened" board;
 * answers are graded against its evidence. While a drill runs, the board's answers are hidden.
 */
export function DefensePanel({
  changeId,
  refreshKey,
  citations,
  onClosedBook,
  onError,
  onOpenCitation
}: {
  changeId: string
  refreshKey: number
  citations: Record<string, CitationInfo>
  onClosedBook: (closed: boolean) => void
  onError: (text: string) => void
  onOpenCitation: (info: CitationInfo) => void
}) {
  const [state, setState] = useState<DefenseState | null>(null)
  const [drill, setDrill] = useState<DrillView | null>(null)
  const [index, setIndex] = useState(0)
  const [answer, setAnswer] = useState('')
  const [grading, setGrading] = useState<AbortController | null>(null)
  const [grade, setGrade] = useState<{ grade: Grade; expected?: string } | null>(null)
  const [count, setCount] = useState(6)
  const box = useRef<HTMLTextAreaElement>(null)

  const load = useCallback(() => api.defense(changeId).then(setState, e => onError(e instanceof Error ? e.message : String(e))), [changeId, onError])
  useEffect(() => void load(), [load, refreshKey])

  // Pick an unfinished drill back up where it was left, after a reload or on another day.
  const resumed = useRef(false)
  useEffect(() => {
    if (resumed.current || !state || drill) return
    resumed.current = true
    const open = state.drills.find(d => d.finishedAt === null && d.answered < d.questions)
    if (!open) return
    void api.drill(open.id).then(d => {
      setDrill(d)
      setIndex(Math.max(0, d.questions.findIndex(q => !d.answers.some(a => a.question === q.id))))
      onClosedBook(true)
    })
  }, [state, drill, onClosedBook])
  useEffect(() => () => onClosedBook(false), [onClosedBook])

  const start = async () => {
    try {
      const d = await api.startDrill(changeId, count)
      setDrill(d)
      setIndex(0)
      setGrade(null)
      setAnswer('')
      onClosedBook(true)
      window.setTimeout(() => box.current?.focus(), 50)
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    }
  }

  const submit = async () => {
    if (!drill || grading) return
    const question = drill.questions[index]!
    const abort = new AbortController()
    setGrading(abort)
    try {
      const result = await api.answer(drill.id, question.id, answer, abort.signal)
      setDrill(result.drill)
      setGrade({ grade: result.grade, expected: result.question.expected })
    } catch (e) {
      if (!abort.signal.aborted) onError(e instanceof Error ? e.message : String(e))
    } finally {
      setGrading(null)
    }
  }

  const next = () => {
    setGrade(null)
    setAnswer('')
    setIndex(i => i + 1)
    window.setTimeout(() => box.current?.focus(), 50)
  }

  const finish = async () => {
    if (!drill) return
    try {
      await api.finishDrill(drill.id)
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    }
    setDrill(null)
    setGrade(null)
    onClosedBook(false)
    void load()
  }

  if (!state) return <p className="panel-note">Loading…</p>

  if (drill) {
    const question = drill.questions[index]
    const last = index >= drill.questions.length - 1
    return (
      <>
        <p className="panel-note">
          Question {index + 1} of {drill.questions.length}. Answer from memory: the board's answers are hidden until you finish.
        </p>
        {question && (
          <div className="question">
            <span className="chip">{KIND[question.kind]} · {question.area}</span>
            <div className="question-prompt">{question.prompt}</div>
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
              <GradeView grade={grade.grade} expected={grade.expected} citations={citations} onOpenCitation={onOpenCitation} />
            )}
          </div>
        )}
        <div className="proposal-actions">
          {grade && !last && <button className="btn" data-variant="primary" onClick={next}>Next question</button>}
          <button className="btn" data-variant={grade && last ? 'primary' : undefined} onClick={() => void finish()}>
            {grade && last ? 'Finish and mark the board' : 'End drill'}
          </button>
        </div>
      </>
    )
  }

  return (
    <>
      <div className="meter" aria-label={`Readiness ${state.readiness} percent`}>
        <span className="panel-note">Readiness</span>
        <span className="meter-value">{state.readiness}%</span>
        <div className="meter-bar"><div className="meter-fill" style={{ width: `${state.readiness}%` }} /></div>
      </div>
      <p className="panel-note">A tough reviewer asks about this change: why this and not that, what breaks, how data flows, why a file is touched. Each answer is one model call, graded against the evidence.</p>
      <div className="proposal-actions" style={{ alignItems: 'center' }}>
        <select className="field" style={{ width: 'auto' }} value={count} onChange={e => setCount(Number(e.target.value))} aria-label="How many questions">
          {[3, 6, 10].map(n => <option key={n} value={n}>{n} questions</option>)}
        </select>
        <button className="btn" data-variant="primary" onClick={() => void start()}>Start a drill</button>
      </div>
      {state.standings.length > 0 && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: 'var(--s-1)' }}>
          <h2>Areas</h2>
          {state.standings.map(s => (
            <div key={s.area} style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--s-2)', fontSize: 'var(--text-sm)' }}>
              <span style={{ overflowWrap: 'anywhere' }}>{s.area}</span>
              <span className="status-word" data-status={s.status}>{STATUS[s.status]}</span>
            </div>
          ))}
        </section>
      )}
      <button className="btn" onClick={() => void api.download(`/changes/${changeId}/brief`).catch(e => onError(e.message))}>Download defense brief</button>
      {state.drills.length > 0 && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: 'var(--s-1)' }}>
          <h2>History</h2>
          {state.drills.map(d => (
            <div key={d.id} className="proposal-why">
              {new Date(d.startedAt).toLocaleString()} · {d.answered}/{d.questions} answered{d.readiness !== null ? ` · ${d.readiness}%` : ' · not finished'}
            </div>
          ))}
        </section>
      )}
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
