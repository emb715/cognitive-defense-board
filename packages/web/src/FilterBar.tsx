import { useEffect } from 'react'
import type { BoardFilter, CardKind } from './scan.ts'

type Props = {
  areas: Array<{ area: string; count: number }>
  kinds: Array<CardKind & { count: number }>
  filter: BoardFilter
  onChange: (filter: BoardFilter) => void
  /** How many cards match, and which one the view is on (−1 before the first step). */
  count: number
  at: number
  onPrevious: () => void
  onNext: () => void
  onClear: () => void
  /** An area just picked on a diagram, offered as a filter. */
  offer?: string | null
  onDismissOffer: () => void
  /** Long cards on the board, and whether all of them are open. Absent when nothing folds. */
  folds?: { open: boolean; onExpandAll: () => void; onCollapseAll: () => void }
}

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA'].includes(target.tagName) || Boolean(target.closest('dialog[open]')))

/** Narrow the board to an area and/or a kind of card, step through the matches, and fold or open long cards. */
export function FilterBar({ areas, kinds, filter, onChange, count, at, onPrevious, onNext, onClear, offer, onDismissOffer, folds }: Props) {
  const active = Boolean(filter.area || filter.kind)

  // Esc clears the filter (or the offer) before the canvas sees it, so a second Esc clears the selection.
  useEffect(() => {
    if (!active && !offer) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isTyping(event.target)) return
      if (active) onClear()
      else onDismissOffer()
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [active, offer, onClear, onDismissOffer])

  return (
    <div className="bar filter-bar" data-floating role="toolbar" aria-label="Filter the board">
      {(areas.length > 0 || kinds.length > 0) && (
        <div className="bar-group">
          <select className="field" data-size="sm" aria-label="Area" value={filter.area ?? ''} onChange={e => onChange({ ...filter, area: e.target.value || undefined })}>
            <option value="">All areas</option>
            {areas.map(a => (
              <option key={a.area} value={a.area}>
                {a.area} ({a.count})
              </option>
            ))}
          </select>
          <select className="field" data-size="sm" aria-label="Kind" value={filter.kind ?? ''} onChange={e => onChange({ ...filter, kind: e.target.value || undefined })}>
            <option value="">All kinds</option>
            {kinds.map(k => (
              <option key={k.id} value={k.id}>
                {k.label} ({k.count})
              </option>
            ))}
          </select>
        </div>
      )}
      {active && (
        <div className="bar-group">
          <span className="filter-count" aria-live="polite">
            {count === 0 ? 'No matches' : at >= 0 ? `${at + 1} of ${count}` : `${count} match${count === 1 ? '' : 'es'}`}
          </span>
          <button className="btn" data-size="sm" onClick={onPrevious} disabled={count === 0} title="Previous match">
            Previous
          </button>
          <button className="btn" data-size="sm" onClick={onNext} disabled={count === 0} title="Next match">
            Next
          </button>
          <button className="btn" data-size="sm" data-variant="quiet" onClick={onClear} title="Clear the filter (Esc)">
            Clear
          </button>
        </div>
      )}
      {offer && !active && (
        <div className="bar-group">
          <button className="btn" data-size="sm" data-variant="primary" onClick={() => onChange({ area: offer })}>
            Filter to {offer}
          </button>
          <button className="icon-btn" onClick={onDismissOffer} title="Not now (Esc)" aria-label="Dismiss">
            ×
          </button>
        </div>
      )}
      {folds && (
        <>
          <div className="bar-divider" />
          <button className="btn" data-size="sm" data-variant="quiet" onClick={folds.open ? folds.onCollapseAll : folds.onExpandAll} title={folds.open ? 'Show long cards short' : 'Show every card in full'}>
            {folds.open ? 'Collapse all' : 'Expand all'}
          </button>
        </>
      )}
    </div>
  )
}
