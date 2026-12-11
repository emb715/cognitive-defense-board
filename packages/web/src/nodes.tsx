import { Handle, NodeResizer, Position, type Node, type NodeProps } from '@xyflow/react'
import { createContext, useContext, useEffect, useRef, type KeyboardEvent } from 'react'
import type { CardRole, Item, Placed } from '../../core/src/types.ts'
import type { EntityInput, FlowInput } from '../../core/src/diagrams.ts'
import type { CitationInfo } from './api.ts'
import { previewProps } from './cite-preview.tsx'
import type { ContextInput, ThreatInput } from '../../core/src/context-diagrams.ts'
import { parseGlossary, type Term } from '../../core/src/glossary.ts'
import { ContextDiagram, ThreatModel } from './context-diagrams.tsx'
import { Glossed, GlossaryList } from './glossary.tsx'
import { DIAGRAM_CARDS } from '../../core/src/diagrams.ts'
import { DiagramCardBody, FormatHelp } from './diagram-cards.tsx'
import { shortText } from './scan.ts'
import { DataModel, DiffView, FlowDiagram, HeatMap, ImpactGraph, OptionsMatrices, RiskMatrix, SequenceDiagram, StateDiagram, TimelineStrip, type ComparedDecision, type Episode, type HeatTile, type PlacedRisk, type impactFor } from './diagrams.tsx'

/** What a node can ask the board to do. Provided once by the canvas. */
export type NodeActions = {
  editingId: string | null
  startEditing: (id: string) => void
  commit: (id: string, fields: Record<string, unknown>) => void
  stopEditing: () => void
  resize: (id: string, box: { x: number; y: number; w: number; h: number }) => void
  /** Keep where the parts of a card's drawing were dragged; null puts them back where the flows place them. */
  place: (id: string, placed: Placed | null) => void
  /** How each evidence id reads and opens, for this board. */
  citations: Record<string, CitationInfo>
  hand: (id: string) => void
  openCitation: (info: CitationInfo) => void
  /** Items an agent is on right now. */
  busy: Set<string>
  /** The parts and flows a "How it works" card draws, if it is one. */
  diagramFor: (id: string) => FlowInput | undefined
  /** The areas a change map's heat-map card draws, if it is one. */
  heatFor: (id: string) => HeatTile[] | undefined
  /** The dependents a System impact graph card draws, if it is one. */
  impactFor: (id: string) => ReturnType<typeof impactFor> | undefined
  /** The days a timeline strip card draws, if it is one. */
  timelineFor: (id: string) => Episode[] | undefined
  /** The decisions a Decisions matrix card draws, if it is one. */
  optionsFor: (id: string) => ComparedDecision[] | undefined
  /** The risks a risk-matrix card places, if it is one. */
  risksFor: (id: string) => PlacedRisk[] | undefined
  /** The data structures a "Data model" card draws, if it is one. */
  dataModelFor: (id: string) => EntityInput[] | undefined
  /** The inputs a threat model card draws from the boundary cards beside it, if it is one. */
  threatFor: (id: string) => ThreatInput[] | undefined
  /** The system a system context card draws, if it is one. */
  contextFor: (id: string) => ContextInput | undefined
  /** The board's glossary: these terms are marked in card text and show their meaning on hover. */
  glossary: Term[]
  /** Move the view to an item. */
  focus: (id: string) => void
  /** Open comments on each item, for its badge. */
  comments: Record<string, number>
  /** Open an item's comment threads in the side panel. */
  openComments: (id: string) => void
  /** Open a long card to its full text, or fold it back to its first lines. */
  toggleFold: (id: string) => void
  /** An area picked on a diagram (a heat-map tile, a dependency box): offered as a filter. */
  offerArea: (area: string) => void
}
export const NodeActionsContext = createContext<NodeActions | null>(null)
const useActions = () => {
  const actions = useContext(NodeActionsContext)
  if (!actions) throw new Error('node outside the canvas')
  return actions
}

/** `fold` marks a long card: shown short, or opened to its full text. Absent, the card shows as it is. */
export type ItemNode = Node<{ item: Item; fold?: 'short' | 'full' }, string>

/** How many comments an item has, opening its threads; on a selected item without any, a way to start one. */
export function CommentBadge({ id, selected }: { id: string; selected?: boolean }) {
  const actions = useContext(NodeActionsContext)
  const count = actions?.comments[id] ?? 0
  if (!actions || (count === 0 && !selected)) return null
  return (
    <button
      className="comment-badge nodrag"
      data-empty={count === 0 || undefined}
      title={count ? `${count} comment${count === 1 ? '' : 's'}: open the thread` : 'Comment on this'}
      aria-label={count ? `${count} comment${count === 1 ? '' : 's'}` : 'Comment on this'}
      onClick={event => {
        event.stopPropagation()
        actions.openComments(id)
      }}
    >
      {count || '+'}
    </button>
  )
}

/** Four connection points. With loose connections any of them can start or end an arrow. */
function Handles() {
  return (
    <>
      <Handle type="source" position={Position.Top} id="t" />
      <Handle type="source" position={Position.Right} id="r" />
      <Handle type="source" position={Position.Bottom} id="b" />
      <Handle type="source" position={Position.Left} id="l" />
    </>
  )
}

const DEFAULT_TITLES = new Set(['Group', 'Untitled board'])

/** A textarea that commits on blur, Escape or Cmd/Ctrl+Enter, and keeps canvas shortcuts out. */
function InlineEdit({ value, onDone, multiline = true, className = 'inline-edit' }: { value: string; onDone: (text: string) => void; multiline?: boolean; className?: string }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const done = useRef(false)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.focus()
    // A placeholder title is selected so typing replaces it; real text gets the caret at its end.
    if (DEFAULT_TITLES.has(el.value)) el.select()
    else el.setSelectionRange(el.value.length, el.value.length)
  }, [])
  const finish = () => {
    if (done.current) return
    done.current = true
    onDone(ref.current?.value ?? value)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    event.stopPropagation()
    if (event.key === 'Escape' || (event.key === 'Enter' && (event.metaKey || event.ctrlKey || !multiline))) {
      event.preventDefault()
      finish()
    }
  }
  return <textarea ref={ref} className={`${className} nodrag nowheel nopan`} defaultValue={value} onBlur={finish} onKeyDown={onKeyDown} rows={multiline ? 3 : 1} aria-label="Edit text" />
}

function Resizer({ id, selected, item, min = { w: 120, h: 80 } }: { id: string; selected: boolean; item: Item; min?: { w: number; h: number } }) {
  const { resize } = useActions()
  if (!('w' in item)) return null
  return (
    <NodeResizer
      isVisible={selected}
      minWidth={min.w}
      minHeight={min.h}
      onResizeEnd={(_, p) => resize(id, { x: Math.round(p.x), y: Math.round(p.y), w: Math.round(p.width), h: Math.round(p.height) })}
    />
  )
}

export function NoteNode({ id, data, selected }: NodeProps<ItemNode>) {
  const { editingId, commit, stopEditing } = useActions()
  const item = data.item
  if (item.kind !== 'note' && item.kind !== 'action') return null
  const editing = editingId === id
  const isAction = item.kind === 'action'
  return (
    <>
      <Resizer id={id} selected={selected} item={item} />
      <div className="note" data-kind={item.kind} data-color={item.kind === 'note' ? item.color : undefined} data-done={isAction && item.done ? '' : undefined}>
        {isAction && (
          <div className="note-head">
            <input
              type="checkbox"
              className="nodrag"
              checked={Boolean(item.done)}
              onChange={event => commit(id, { done: event.target.checked })}
              aria-label="Done"
            />
            Action item
          </div>
        )}
        {editing ? (
          <InlineEdit value={item.text} onDone={text => (text !== item.text ? commit(id, { text }) : stopEditing())} />
        ) : (
          <div className="note-text">{item.text || <span style={{ opacity: 0.5 }}>Empty note</span>}</div>
        )}
        {isAction && (item.owner || item.due) && (
          <div className="note-meta">
            {item.owner && <span className="chip">@{item.owner}</span>}
            {item.due && <span className="chip">due {item.due}</span>}
          </div>
        )}
        <NoteFooter id={id} item={item} selected={selected} />
      </div>
      <CommentBadge id={id} selected={selected} />
      <Handles />
    </>
  )
}

/** What an agent is doing on this note, and the button that hands it over. */
function NoteFooter({ id, item, selected }: { id: string; item: Item; selected: boolean }) {
  const { hand, busy } = useActions()
  const progress = 'progress' in item ? item.progress : undefined
  const working = busy.has(id) || progress?.state === 'working'
  return (
    <>
      {progress && progress.state !== 'done' && (
        <div className="note-progress" data-state={working ? 'working' : progress.state} title={progress.detail}>
          {working ? progress.detail || 'Claude is on it' : `Failed: ${progress.detail ?? 'unknown error'}`}
        </div>
      )}
      {selected && !working && 'text' in item && item.text && (
        <button className="btn nodrag" data-size="sm" onClick={() => hand(id)} title="An agent does this item and delivers the result beside it">
          Hand to Claude
        </button>
      )}
    </>
  )
}

export function TextNode({ id, data, selected }: NodeProps<ItemNode>) {
  const { editingId, commit, stopEditing } = useActions()
  const item = data.item
  if (item.kind !== 'text') return null
  return (
    <div className="board-text" data-size={item.size} data-selected={selected || undefined}>
      {editingId === id ? (
        <InlineEdit value={item.text} onDone={text => (text !== item.text ? commit(id, { text }) : stopEditing())} />
      ) : (
        item.text || <span style={{ opacity: 0.5 }}>Text</span>
      )}
      <CommentBadge id={id} selected={selected} />
      <Handles />
    </div>
  )
}

export function FrameNode({ id, data, selected }: NodeProps<ItemNode>) {
  const { editingId, commit, stopEditing } = useActions()
  const item = data.item
  if (item.kind !== 'group') return null
  return (
    <>
      <Resizer id={id} selected={selected} item={item} min={{ w: 200, h: 120 }} />
      <div className="frame" data-color={item.color}>
        <div className="frame-title">
          {item.step ? <span className="frame-step">{item.step}</span> : null}
          {editingId === id ? (
            <InlineEdit value={item.title} multiline={false} onDone={title => (title !== item.title ? commit(id, { title }) : stopEditing())} />
          ) : (
            <span className="frame-title-text" title={item.title}>
              {item.title || <span style={{ opacity: 0.5 }}>Group</span>}
            </span>
          )}
        </div>
      </div>
      <CommentBadge id={id} selected={selected} />
      <Handles />
    </>
  )
}

const ROLE_LABEL: Partial<Record<CardRole, string>> = {
  overview: 'How it works', sequence: 'Sequence', lifecycle: 'Lifecycle', requirement: 'Asked for', impact: 'Impact', data: 'Data structure', boundary: 'Trust boundary', failure: 'Failure mode',
  area: 'Area', decision: 'Decision', invariant: 'Invariant', risk: 'Risk', loose_end: 'Loose end', follow_up: 'Follow-up',
  plan: 'Plan vs. actual', timeline: 'Timeline', summary: 'Summary', study: 'Study', answer: 'Answer', brief: 'Brief', diff: 'Before/after',
  context: 'System context', glossary: 'Glossary'
}
/** Findings must show their evidence; a finding with none says so. Delivered results cite inside their text. */
const CITED_ROLES = new Set<CardRole>(['diff', 'overview', 'sequence', 'lifecycle', 'requirement', 'impact', 'data', 'boundary', 'failure', 'area', 'decision', 'invariant', 'risk', 'loose_end', 'follow_up', 'plan', 'timeline', 'summary', 'study', 'context', 'glossary'])
const STATUS_LABEL = { defended: 'Defended', shaky: 'Shaky', cant_explain: "Can't explain" } as const

export function CardNode({ id, data, selected }: NodeProps<ItemNode>) {
  const { editingId, commit, stopEditing, citations, openCitation, diagramFor, place, heatFor, impactFor, timelineFor, optionsFor, risksFor, dataModelFor, threatFor, contextFor, glossary, focus, toggleFold, offerArea } = useActions()
  const item = data.item
  if (item.kind !== 'card') return null
  const fold = editingId === id ? undefined : data.fold
  const toggle = () => toggleFold(id)
  const cited = (item.evidence ?? []).map(e => citations[e]).filter((c): c is CitationInfo => Boolean(c))
  // Only explained findings say "inferred" without evidence; a card you made needs none.
  const showCites = cited.length > 0 || (item.by !== 'you' && item.role !== undefined && CITED_ROLES.has(item.role))
  return (
    <>
      {/* A folded card fits its first lines, so only an unfolded one has a height to resize. */}
      {fold !== 'short' && <Resizer id={id} selected={selected} item={item} min={{ w: 200, h: 120 }} />}
      <div className="card" data-status={item.status} data-role={item.role}>
        <div className="card-head">
          <span className="card-title" title={item.title}>{item.title}</span>
          {item.diagram && <FormatHelp kind={item.diagram} />}
          {item.status ? (
            <span className="status-word" data-status={item.status}>{STATUS_LABEL[item.status]}</span>
          ) : (
            <span className="chip" data-tone="accent">{(item.role && ROLE_LABEL[item.role]) || (item.diagram && DIAGRAM_CARDS[item.diagram].label) || (item.by === 'you' ? 'You' : item.by === 'agent' ? 'Agent' : 'Claude')}</span>
          )}
        </div>
        {editingId === id ? (
          <div className="card-body">
            <InlineEdit value={item.body} onDone={body => (body !== item.body ? commit(id, { body }) : stopEditing())} />
          </div>
        ) : item.diagram ? (
          <DiagramCardBody card={item} go={focus} place={place} />
        ) : item.role === 'diff' ? (
          <div className="card-body card-figure scroll-body">
            <DiffView body={item.body} />
          </div>
        ) : item.role === 'glossary' ? (
          <div className="card-body scroll-body">
            <GlossaryList terms={parseGlossary(item.body)} />
          </div>
        ) : contextFor(id) ? (
          <div className="card-body card-figure scroll-body">
            <ContextDiagram input={contextFor(id)!} />
            <p className="figure-text">
              <Glossed text={contextFor(id)!.summary} terms={glossary} />
            </p>
          </div>
        ) : threatFor(id)?.length ? (
          <div className="card-body card-figure scroll-body">
            <ThreatModel inputs={threatFor(id)!} go={focus} />
            <p className="figure-text">{item.body}</p>
          </div>
        ) : timelineFor(id) ? (
          <div className="card-body card-figure scroll-body">
            <TimelineStrip episodes={timelineFor(id)!} go={focus} />
            <p className="figure-text">{item.body}</p>
          </div>
        ) : optionsFor(id) ? (
          <div className="card-body card-figure scroll-body">
            <OptionsMatrices decisions={optionsFor(id)!} go={focus} />
            <p className="figure-text">{item.body}</p>
          </div>
        ) : risksFor(id) ? (
          <div className="card-body card-figure scroll-body">
            <RiskMatrix risks={risksFor(id)!} go={focus} />
            <p className="figure-text">{item.body}</p>
          </div>
        ) : impactFor(id) ? (
          <div className="card-body card-figure scroll-body">
            <ImpactGraph {...impactFor(id)!} go={focus} offer={offerArea} />
            <p className="figure-text">{item.body}</p>
          </div>
        ) : dataModelFor(id) ? (
          <div className="card-body card-figure scroll-body">
            <DataModel entities={dataModelFor(id)!} go={focus} />
            <p className="figure-text">{item.body}</p>
          </div>
        ) : item.role === 'lifecycle' ? (
          // A lifecycle is drawn as a state diagram; its text is what the drawing is read from.
          <div className="card-body card-figure scroll-body">
            <StateDiagram body={item.body} evidence={item.evidence ?? []} citations={citations} open={openCitation} />
          </div>
        ) : heatFor(id) ? (
          <div className="card-body card-figure scroll-body">
            <HeatMap tiles={heatFor(id)!} go={focus} offer={offerArea} />
            <p className="figure-text">{item.body}</p>
          </div>
        ) : item.role === 'sequence' || diagramFor(id) ? (
          // A walk-through or "How it works" is drawn; its text (the trigger, the summary) reads under the drawing.
          <div className="card-body card-figure scroll-body">
            {item.role === 'sequence' ? (
              <SequenceDiagram body={item.body} evidence={item.evidence ?? []} citations={citations} open={openCitation} />
            ) : (
              <FlowDiagram input={diagramFor(id)!} onPlace={placed => place(id, placed)} />
            )}
            <p className="figure-text">
              <Glossed text={item.role === 'sequence' ? item.body.split('\n').filter(l => l.startsWith('Starts when: ')).join('\n') : item.body} terms={glossary} />
            </p>
          </div>
        ) : fold === 'short' ? (
          // Folded: the first lines only; a click on them, or the button, opens the card.
          <div className="card-body" onClick={toggle}>
            <div className="card-short">
              <Glossed text={shortText(item.body)} terms={glossary} />
            </div>
          </div>
        ) : (
          <div className="card-body scroll-body">
            <Glossed text={item.body} terms={glossary} />
          </div>
        )}
        {fold && (
          <button
            className="card-fold nodrag"
            aria-expanded={fold === 'full'}
            onClick={event => {
              event.stopPropagation()
              toggle()
            }}
            // Enter and Space press this button; the canvas must not also start editing the card.
            onKeyDown={event => (event.key === 'Enter' || event.key === ' ') && event.stopPropagation()}
          >
            {fold === 'short' ? 'more' : 'less'}
          </button>
        )}
        {showCites && (
          <div className="cite-set nodrag">
            {cited.length === 0 ? (
              <span className="cite" data-inferred title="No evidence backs this card">inferred</span>
            ) : (
              cited.slice(0, 8).map((c, i) => (
                <button key={i} className="cite" {...previewProps(c)} onClick={() => openCitation(c)}>
                  {c.label}
                </button>
              ))
            )}
            {cited.length > 8 && <span className="cite" data-more title={`${cited.length - 8} more`}>+{cited.length - 8}</span>}
          </div>
        )}
      </div>
      <CommentBadge id={id} selected={selected} />
      <Handles />
    </>
  )
}

export function StrokeNode({ data }: NodeProps<ItemNode>) {
  const item = data.item
  if (item.kind !== 'stroke') return null
  const xs = item.points.filter((_, i) => i % 2 === 0)
  const ys = item.points.filter((_, i) => i % 2 === 1)
  const minX = Math.min(...xs)
  const minY = Math.min(...ys)
  const w = Math.max(...xs) - minX + item.width * 2
  const h = Math.max(...ys) - minY + item.width * 2
  let d = ''
  for (let i = 0; i < item.points.length; i += 2) {
    d += `${i === 0 ? 'M' : 'L'}${item.points[i]! - minX + item.width} ${item.points[i + 1]! - minY + item.width} `
  }
  const stroke = item.color === 'ink' ? 'var(--ink)' : item.color
  return (
    <svg width={w} height={h} style={{ display: 'block', overflow: 'visible' }}>
      <path d={d} fill="none" stroke={stroke} strokeWidth={item.width} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export const nodeTypes = { note: NoteNode, action: NoteNode, text: TextNode, group: FrameNode, card: CardNode, stroke: StrokeNode }
