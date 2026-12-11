import { DIAGRAM_CARDS, parseDiagramCard, type ParsedDiagram } from '../../core/src/diagrams.ts'
import { useEffect, useRef } from 'react'
import type { DiagramKind, Item, Placed } from '../../core/src/types.ts'
import type { CitationInfo } from './api.ts'
import { ThreatModel } from './context-diagrams.tsx'
import { DataModel, FlowDiagram, OptionsMatrices, RiskMatrix, SequenceDiagram, StateDiagram } from './diagrams.tsx'

/**
 * Diagram cards a person adds to any board from the toolbar's Add diagram menu. The card's body
 * alone holds the drawing (core/src/diagrams.ts reads it), so editing the text redraws it; text
 * that can't be read shows as text, with the format it should follow.
 */

type Card = Extract<Item, { kind: 'card' }>

/** The menu's entries, in the order offered. */
export const DIAGRAM_MENU = (Object.keys(DIAGRAM_CARDS) as DiagramKind[]).map(kind => ({ kind, ...DIAGRAM_CARDS[kind] }))

/** A new diagram card of this kind, centred on a point: made by you, with its example body. */
export function newDiagramCard(kind: DiagramKind, centre: { x: number; y: number }) {
  const spec = DIAGRAM_CARDS[kind]
  return {
    kind: 'card' as const,
    by: 'you' as const,
    diagram: kind,
    title: spec.title,
    body: spec.example,
    x: Math.round(centre.x - spec.size.w / 2),
    y: Math.round(centre.y - spec.size.h / 2),
    ...spec.size
  }
}

/** Whether a card is a diagram card that draws (its text reads). */
export const drawsDiagram = (item: Item) => item.kind === 'card' && Boolean(item.diagram) && parseDiagramCard(item.diagram!, item.body) !== null

const none = () => {}
const NO_CITES: Record<string, CitationInfo> = {}

function Drawing({ parsed, card, go, place }: { parsed: ParsedDiagram; card: Card; go: (id: string) => void; place?: (id: string, placed: Placed | null) => void }) {
  switch (parsed.kind) {
    case 'flow':
      return <FlowDiagram input={{ ...parsed.value, placed: card.placed }} onPlace={place && (placed => place(card.id, placed))} />
    case 'sequence':
      return <SequenceDiagram body="" steps={parsed.value.steps} evidence={[]} citations={NO_CITES} open={none} />
    case 'lifecycle':
      return <StateDiagram body="" lifecycle={parsed.value} evidence={[]} citations={NO_CITES} open={none} />
    case 'options':
      return <OptionsMatrices decisions={[{ id: card.id, title: card.title, matrix: parsed.value, redFlag: false }]} go={go} />
    case 'data':
      return <DataModel entities={parsed.value} go={none} />
    case 'risk':
      return <RiskMatrix risks={parsed.value} go={none} />
    case 'threat':
      return <ThreatModel inputs={parsed.value} go={none} />
  }
}

/** What the drawing doesn't show on its own: a flow's numbered labels, a sequence's trigger. */
function Caption({ parsed }: { parsed: ParsedDiagram }) {
  if (parsed.kind === 'flow') {
    const name = (id: string) => parsed.value.parts.find(p => p.id === id)?.name ?? id
    return <p className="figure-text">{parsed.value.flows.map((f, i) => `${i + 1}. ${name(f.from)} → ${name(f.to)}${f.label ? `: ${f.label}` : ''}`).join('\n')}</p>
  }
  if (parsed.kind === 'sequence' && parsed.value.trigger) return <p className="figure-text">Starts when: {parsed.value.trigger}</p>
  return null
}

/** A format hint, its `quoted` pieces set as code. */
function Hint({ kind }: { kind: DiagramKind }) {
  return <>{DIAGRAM_CARDS[kind].hint.split('`').map((piece, i) => (i % 2 ? <code key={i}>{piece}</code> : piece))}</>
}

/** The format a kind reads, with its example, folded behind a "Format" link in the card's head. */
export function FormatHelp({ kind }: { kind: DiagramKind }) {
  const spec = DIAGRAM_CARDS[kind]
  return (
    <details className="diagram-format nodrag nowheel" onDoubleClick={event => event.stopPropagation()}>
      <summary title={spec.hint.replace(/`/g, '')}>Format</summary>
      <div className="diagram-format-panel">
        <p>
          <Hint kind={kind} />
        </p>
        <pre>{spec.example}</pre>
      </div>
    </details>
  )
}

/** A diagram card's body: its drawing, or its text and the format it should follow when nothing in it reads. */
export function DiagramCardBody({ card, go, place }: { card: Card; go: (id: string) => void; place?: (id: string, placed: Placed | null) => void }) {
  const kind = card.diagram!
  const parsed = parseDiagramCard(kind, card.body)
  if (!parsed) {
    return (
      <div className="card-body scroll-body">
        {card.body || <span className="diagram-hint">Empty.</span>}
        <p className="diagram-hint" role="status">Nothing to draw yet. <Hint kind={kind} /></p>
      </div>
    )
  }
  const skipped = parsed.skipped
  return (
    <div className="card-body card-figure scroll-body">
      <Drawing parsed={parsed} card={card} go={go} place={place} />
      <Caption parsed={parsed} />
      {skipped.length > 0 && (
        <p className="diagram-hint" role="status" title={skipped.join('\n')}>
          {skipped.length === 1 ? `Not drawn: “${skipped[0]}”` : `${skipped.length} lines not drawn, first “${skipped[0]}”`}. <Hint kind={kind} />
        </p>
      )}
    </div>
  )
}

/** The Add diagram menu over the canvas toolbar; closes on a pick, Escape or a click elsewhere. */
export function DiagramMenu({ onPick, onClose }: { onPick: (kind: DiagramKind) => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>('[role=menuitem]')?.focus()
    const away = (event: MouseEvent) => !ref.current?.contains(event.target as Node) && !(event.target as Element).closest?.('[data-diagram-menu-toggle]') && onClose()
    const esc = (event: KeyboardEvent) => event.key === 'Escape' && onClose()
    window.addEventListener('mousedown', away)
    window.addEventListener('keydown', esc)
    return () => {
      window.removeEventListener('mousedown', away)
      window.removeEventListener('keydown', esc)
    }
  }, [onClose])
  const move = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const items = [...(ref.current?.querySelectorAll<HTMLButtonElement>('[role=menuitem]') ?? [])]
    const at = items.indexOf(document.activeElement as HTMLButtonElement)
    items[(at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
  }
  return (
    <div className="menu" data-anchor="toolbar" ref={ref} role="menu" aria-label="Add diagram" onKeyDown={move}>
      {DIAGRAM_MENU.map(d => (
        <button key={d.kind} className="menu-item" role="menuitem" title={d.hint.replace(/`/g, '')} onClick={() => onPick(d.kind)}>
          {d.label}
          <small>{MENU_NOTE[d.kind]}</small>
        </button>
      ))}
    </div>
  )
}

const MENU_NOTE: Record<DiagramKind, string> = {
  flow: 'parts and arrows',
  sequence: 'steps between parts',
  lifecycle: 'states and transitions',
  options: 'options against criteria',
  data: 'entities and relations',
  risk: 'likelihood × impact',
  threat: 'inputs crossing boundaries'
}
