import { HEAT_TITLE, OPTIONS_TITLE, RISK_TITLE, TIMELINE_TITLE, areaStats, episodeStats } from '../../core/src/diagrams.ts'
import type { Item } from '../../core/src/types.ts'
import type { Work } from './api.ts'
import { scopeChips } from './changes.tsx'

type Card = Extract<Item, { kind: 'card' }>

/** What the board says about a change, counted from its own cards. */
export function summarize(items: Item[]) {
  const cards = items.filter((i): i is Card => i.kind === 'card')
  const areas = cards.filter(c => c.role === 'area' && c.title !== HEAT_TITLE)
  const stats = areas.map(a => areaStats(a.body)).filter((s): s is NonNullable<typeof s> => s !== null)
  const days = cards.filter(c => c.role === 'timeline' && c.title !== TIMELINE_TITLE)
  const count = (...roles: string[]) => cards.filter(c => c.role && roles.includes(c.role) && c.title !== OPTIONS_TITLE && c.title !== RISK_TITLE).length
  const sections = items
    .filter((i): i is Extract<Item, { kind: 'group' }> => i.kind === 'group')
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map(g => ({ id: g.id, title: g.title }))
  return {
    text: cards.find(c => c.role === 'summary')?.body ?? '',
    numbers: [
      { label: 'areas changed', value: areas.length },
      { label: 'files', value: stats.reduce((n, s) => n + s.files, 0) },
      { label: 'lines added', value: stats.reduce((n, s) => n + s.additions, 0), sign: '+' },
      { label: 'lines removed', value: stats.reduce((n, s) => n + s.deletions, 0), sign: '−' },
      { label: 'commits', value: days.reduce((n, d) => n + episodeStats(d.body).commits, 0) },
      { label: 'decisions', value: count('decision') },
      { label: 'walk-throughs', value: count('sequence') },
      { label: 'risks and loose ends', value: count('risk', 'loose_end', 'follow_up') }
    ].filter(n => n.value > 0),
    sections
  }
}

/**
 * The panel a "What happened" board opens on: what the change is, its size, a way into each
 * section, the brief, and the switch for readiness tracking. Nothing here grades the reader.
 */
export function SummaryPanel({
  items,
  change,
  readiness,
  onReadiness,
  onOpenBrief,
  onFocus
}: {
  items: Item[]
  change: Work
  readiness: boolean
  onReadiness: (on: boolean) => void
  onOpenBrief: () => void
  onFocus: (id: string) => void
}) {
  const s = summarize(items)
  const chips = scopeChips(change.scope)
  return (
    <>
      <section className="summary" aria-label="In short">
        <h2>{change.name}</h2>
        {chips.length > 0 && (
          <div className="scope-line">
            {chips.map(c => <span key={c} className="chip">{c}</span>)}
          </div>
        )}
        {s.text ? <p className="summary-text">{s.text}</p> : <p className="panel-note">Explain the change to get a summary.</p>}
      </section>
      {s.numbers.length > 0 && (
        <dl className="figures">
          {s.numbers.map(n => (
            <div key={n.label}>
              <dt>{n.label}</dt>
              <dd>{n.sign ?? ''}{n.value.toLocaleString()}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="proposal-actions">
        <button className="btn" data-variant="primary" onClick={onOpenBrief} title="One page with the diagrams, decisions, risks and diffs">
          Open the brief
        </button>
      </div>
      {s.sections.length > 0 && (
        <nav className="section-list" aria-label="Sections on the board">
          <h2>On the board</h2>
          {s.sections.map(g => (
            <button key={g.id} className="menu-item" onClick={() => onFocus(g.id)}>{g.title}</button>
          ))}
        </nav>
      )}
      <label className="switch-row">
        <input type="checkbox" role="switch" checked={readiness} onChange={e => onReadiness(e.target.checked)} />
        <span>
          <strong>Readiness</strong>
          <span className="panel-note">
            {readiness
              ? 'On: a score, defended / shaky / can\'t explain marks on the board and in the brief, and tests.'
              : 'Off: the board and the brief only explain. Turn it on to test yourself and track how well you can explain this change.'}
          </span>
        </span>
      </label>
    </>
  )
}
