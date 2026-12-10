import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { Board, Layout, Proposal, ProposalItem } from '../../core/src/types.ts'
import type { BoardSummary } from './api.ts'

// --- board menu --------------------------------------------------------------------------------

export function BoardMenu({
  boards,
  currentId,
  onOpen,
  onNew,
  onPlan,
  onExplain,
  onDemo,
  onDelete,
  onClose
}: {
  boards: BoardSummary[]
  currentId: string | null
  onOpen: (id: string) => void
  onNew: () => void
  onPlan: () => void
  onExplain: () => void
  /** Build the demo board (every component on made-up data) and open it. */
  onDemo?: () => void
  onDelete: () => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const away = (event: MouseEvent) => !ref.current?.contains(event.target as Node) && onClose()
    const esc = (event: KeyboardEvent) => event.key === 'Escape' && onClose()
    window.addEventListener('mousedown', away)
    window.addEventListener('keydown', esc)
    return () => {
      window.removeEventListener('mousedown', away)
      window.removeEventListener('keydown', esc)
    }
  }, [onClose])
  const count = (b: BoardSummary) => Object.entries(b.counts).filter(([k]) => k !== 'arrow' && k !== 'group').reduce((n, [, v]) => n + v, 0)
  return (
    <div className="menu" ref={ref} role="menu" style={{ top: 48, left: 12 }}>
      <button className="menu-item" role="menuitem" onClick={onPlan}>
        New board from a plan…
      </button>
      <button className="menu-item" role="menuitem" onClick={onExplain}>
        Explain a change…
      </button>
      <button className="menu-item" role="menuitem" onClick={onNew}>
        New blank board
      </button>
      {onDemo && (
        <button className="menu-item" role="menuitem" onClick={onDemo} title="A board showing every component, made from a small made-up project. No model call.">
          Load the demo board
        </button>
      )}
      {boards.length > 0 && <div className="menu-divider" />}
      {boards.map(b => (
        <button key={b.id} className="menu-item" role="menuitem" aria-current={b.id === currentId} onClick={() => onOpen(b.id)}>
          <span>{b.name}</span>
          <small>
            {count(b)} items{b.pending ? ` · ${b.pending} to review` : ''}
          </small>
        </button>
      ))}
      {currentId && (
        <>
          <div className="menu-divider" />
          <button className="menu-item" role="menuitem" onClick={onDelete} style={{ color: 'var(--danger)' }}>
            Delete this board…
          </button>
        </>
      )}
    </div>
  )
}

// --- plan to board -----------------------------------------------------------------------------

export function PlanDialog({ open, onClose, onSubmit }: { open: boolean; onClose: () => void; onSubmit: (description: string, layout: Layout | undefined, signal: AbortSignal) => Promise<void> }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [description, setDescription] = useState('')
  const [layout, setLayout] = useState<Layout | 'auto'>('auto')
  const [busy, setBusy] = useState<AbortController | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
  }, [open])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!description.trim() || busy) return
    const abort = new AbortController()
    setBusy(abort)
    setError('')
    try {
      await onSubmit(description, layout === 'auto' ? undefined : layout, abort.signal)
      setDescription('')
    } catch (e) {
      if (!abort.signal.aborted) setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
    }
  }

  const cancel = () => {
    busy?.abort()
    onClose()
  }

  return (
    <dialog ref={ref} className="dialog" onCancel={event => (event.preventDefault(), cancel())} aria-labelledby="plan-title">
      <form onSubmit={submit}>
        <h2 id="plan-title">New board from a plan</h2>
        <p>Describe what you're planning. Claude lays it out once, with no tools. You can change everything afterwards.</p>
        <textarea
          className="field"
          value={description}
          onChange={e => setDescription(e.target.value)}
          placeholder="e.g. Move the login server to the new auth library: audit current flows, write adapters, migrate in two phases, then remove the old code."
          autoFocus
          disabled={Boolean(busy)}
          aria-label="Plan description"
        />
        <div className="choice-set" role="radiogroup" aria-label="Layout">
          {(['auto', 'route', 'columns', 'map'] as const).map(value => (
            <label key={value} className="choice">
              <input type="radio" name="layout" value={value} checked={layout === value} onChange={() => setLayout(value)} disabled={Boolean(busy)} />
              {value === 'auto' ? 'Let Claude choose' : value === 'route' ? 'Route (steps in order)' : value === 'columns' ? 'Columns' : 'Map (around a centre)'}
            </label>
          ))}
        </div>
        {error && <p style={{ color: 'var(--danger)' }}>{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn" data-variant="quiet" onClick={cancel}>
            {busy ? 'Stop' : 'Cancel'}
          </button>
          <button type="submit" className="btn" data-variant="primary" disabled={!description.trim() || Boolean(busy)}>
            {busy ? 'Laying it out…' : 'Lay it out'}
          </button>
        </div>
      </form>
    </dialog>
  )
}

// --- ask about this ----------------------------------------------------------------------------

export function AskDialog({ open, count, onClose, onAsk }: { open: boolean; count: number; onClose: () => void; onAsk: (question: string) => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [question, setQuestion] = useState('')
  useEffect(() => {
    const dialog = ref.current
    if (open && dialog && !dialog.open) dialog.showModal()
    if (!open && dialog?.open) dialog.close()
  }, [open])
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!question.trim()) return
    onAsk(question.trim())
    setQuestion('')
  }
  return (
    <dialog ref={ref} className="dialog" onCancel={e => (e.preventDefault(), onClose())} aria-labelledby="ask-title">
      <form onSubmit={submit}>
        <h2 id="ask-title">Ask about this</h2>
        <p>{count ? `About the ${count} item${count > 1 ? 's' : ''} you selected.` : 'About the whole board.'} An agent answers, reading the code behind it when the board explains a change, and the answer lands beside them.</p>
        <textarea className="field" value={question} onChange={e => setQuestion(e.target.value)} autoFocus placeholder="What would break if…? Why did we…?" aria-label="Question" />
        <div className="dialog-actions">
          <button type="button" className="btn" data-variant="quiet" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn" data-variant="primary" disabled={!question.trim()}>Ask</button>
        </div>
      </form>
    </dialog>
  )
}

// --- proposals ---------------------------------------------------------------------------------

function describe(item: ProposalItem, board: Board): { what: string; detail?: string } {
  const text = (id: string) => {
    const found = board.items.find(i => i.id === id)
    if (!found) return '(gone)'
    return 'text' in found ? found.text : 'title' in found ? found.title : id
  }
  const p = item.payload
  switch (p.kind) {
    case 'note':
      return { what: `New note: ${p.text}` }
    case 'action':
      return { what: `New action item: ${p.text}`, detail: [p.owner && `@${p.owner}`, p.due && `due ${p.due}`].filter(Boolean).join(' · ') || undefined }
    case 'group':
      return { what: `Group ${p.notes.length} items as "${p.title}"`, detail: p.notes.map(text).join(' · ') }
    case 'result':
      return { what: `Result for "${text(p.note)}": ${p.title}`, detail: p.body.length > 280 ? p.body.slice(0, 280) + '…' : p.body }
  }
}

export function ProposalsPanel({
  board,
  proposals,
  onAccept,
  onSkip,
  onTakeBack,
  onAcceptAll
}: {
  board: Board
  proposals: Proposal[]
  onAccept: (id: string) => void
  onSkip: (id: string) => void
  onTakeBack: (id: string) => void
  onAcceptAll: (proposal: Proposal) => void
}) {
  return (
    <aside className="panel" aria-label="Suggestions">
      <h2>Suggestions</h2>
      <p className="panel-note">Changes proposed by Claude wait here. Nothing changes until you accept, and you can take an accepted change back.</p>
      {proposals.length === 0 && <p className="panel-note">Nothing to review.</p>}
      {proposals.map(proposal => {
        const pending = proposal.items.filter(i => i.state === 'pending')
        return (
          <section key={proposal.id} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--s-2)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--s-2)' }}>
              <span className="proposal-summary" style={{ flex: 1 }}>
                {proposal.summary}
              </span>
              {pending.length > 1 && (
                <button className="btn" data-size="sm" onClick={() => onAcceptAll(proposal)}>
                  Accept all
                </button>
              )}
            </div>
            {proposal.items
              .filter(i => i.state === 'pending' || i.state === 'accepted')
              .map(item => {
                const { what, detail } = describe(item, board)
                return (
                  <div key={item.id} className="proposal" data-state={item.state}>
                    <div className="proposal-what">{what}</div>
                    {detail && <div className="proposal-detail">{detail}</div>}
                    <div className="proposal-why">Why: {item.reason}</div>
                    <div className="proposal-actions">
                      {item.state === 'pending' ? (
                        <>
                          <button className="btn" data-size="sm" data-variant="primary" onClick={() => onAccept(item.id)}>
                            Accept
                          </button>
                          <button className="btn" data-size="sm" onClick={() => onSkip(item.id)}>
                            Skip
                          </button>
                        </>
                      ) : (
                        <>
                          <span className="chip" data-tone="ok">Accepted</span>
                          <button className="btn" data-size="sm" data-variant="quiet" onClick={() => onTakeBack(item.id)}>
                            Take back
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )
              })}
          </section>
        )
      })}
    </aside>
  )
}
