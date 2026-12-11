import {
  areaStats, DATA_MODEL_TITLE, episodeStats, HEAT_SHAPE, HEAT_TITLE, impactStats, LANES, layoutEntities, layoutFlow, layoutImpact, layoutOptions, layoutRiskMatrix, layoutSequence, layoutStates, layoutTimeline, layoutTreemap, parseDataModel, parseLifecycle, parseOptions, parseSequence, riskLevels, type EntityInput, type FlowInput, type Level, type LifecycleInput, type SequenceStepInput, type OptionsMatrix, type RiskKind
} from '../../core/src/diagrams.ts'
import { splitHunks } from '../../core/src/defense/diffs.ts'
import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { Item, Placed } from '../../core/src/types.ts'
import type { CitationInfo } from './api.ts'
import { previewProps } from './cite-preview.tsx'

/**
 * Diagrams drawn from the board's own cards, so editing a card or an arrow redraws them:
 * "How it works" as parts and flows, and each sequence card as lifelines. Same geometry as the
 * defense brief (core/src/diagrams.ts).
 */

/** For each "How it works" lead card: the other overview cards in its section, and the arrows between them. */
export function flowDiagrams(items: Item[]): Map<string, FlowInput> {
  const out = new Map<string, FlowInput>()
  for (const lead of items) {
    if (lead.kind !== 'card' || lead.role !== 'overview' || lead.title !== 'How it works') continue
    const parts = items.filter((i): i is Extract<Item, { kind: 'card' }> => i.kind === 'card' && i.role === 'overview' && i.id !== lead.id && i.group === lead.group)
    const ids = new Set(parts.map(p => p.id))
    const flows = items.filter((i): i is Extract<Item, { kind: 'arrow' }> => i.kind === 'arrow' && ids.has(i.from) && ids.has(i.to))
    if (parts.length) out.set(lead.id, { parts: parts.map(p => ({ id: p.id, name: p.title, does: p.body.split('\nArea:')[0]! })), flows: flows.map(f => ({ from: f.from, to: f.to, label: f.label ?? '' })), placed: lead.kind === 'card' ? lead.placed : undefined })
  }
  return out
}

/**
 * Parts and flows. With `onPlace`, a part drags to a new spot inside the drawing (its arrows follow),
 * and the spot is kept on the card; "Reset layout" puts every part back where the flows place it.
 */
export function FlowDiagram({ input, onPlace }: { input: FlowInput; onPlace?: (placed: Placed | null) => void }) {
  const [drag, setDrag] = useState<{ id: string; x: number; y: number } | null>(null)
  /** Where the drag began: the pointer, the part, drawing units per screen pixel, and the drawing's size then. */
  const from = useRef<{ id: string; px: number; py: number; x: number; y: number; scale: number; width: number; height: number; at?: { x: number; y: number } } | null>(null)
  const l = layoutFlow(drag ? { ...input, placed: { ...input.placed, [drag.id]: { x: drag.x, y: drag.y } } } : input)
  // While a part moves the drawing keeps its size, so the part stays under the pointer; it grows on drop.
  const width = from.current?.width ?? l.width
  const height = from.current?.height ?? l.height
  const { w, h } = l.box

  const down = (event: PointerEvent<SVGGElement>, id: string) => {
    if (!onPlace || event.button !== 0) return
    const svg = event.currentTarget.ownerSVGElement
    const at = l.nodes.find(n => n.id === id)
    if (!svg || !at) return
    event.stopPropagation()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    const rect = svg.getBoundingClientRect()
    from.current = { id, px: event.clientX, py: event.clientY, x: at.x, y: at.y, scale: rect.width ? l.width / rect.width : 1, width: l.width, height: l.height }
  }
  const move = (event: PointerEvent<SVGGElement>) => {
    const f = from.current
    if (!f) return
    const x = Math.max(0, Math.round(f.x + (event.clientX - f.px) * f.scale))
    const y = Math.max(0, Math.round(f.y + (event.clientY - f.py) * f.scale))
    f.at = { x, y }
    setDrag({ id: f.id, x, y })
  }
  // Read the spot from the ref: a quick release can come before React has drawn the last move.
  const up = () => {
    const f = from.current
    from.current = null
    setDrag(null)
    if (f?.at && onPlace && (Math.abs(f.at.x - f.x) > 2 || Math.abs(f.at.y - f.y) > 2)) onPlace({ ...input.placed, [f.id]: f.at })
  }

  return (
    <>
      <svg className="diagram" data-movable={onPlace ? '' : undefined} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`How it works: ${input.parts.length} parts and ${input.flows.length} flows`}>
        <defs>
          <marker id="flow-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0 0L10 5L0 10z" className="arrowhead" />
          </marker>
        </defs>
        {l.edges.map(e => (
          <path key={`e${e.n}`} className="flow" d={e.path} markerEnd="url(#flow-arrow)" />
        ))}
        {l.nodes.map(n => (
          <g
            key={n.id}
            className={onPlace ? 'part nodrag' : 'part'}
            data-dragging={drag?.id === n.id || undefined}
            onPointerDown={event => down(event, n.id)}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
          >
            <title>{`${input.parts.find(p => p.id === n.id)?.name}: ${input.parts.find(p => p.id === n.id)?.does}`}</title>
            <rect x={n.x} y={n.y} width={w} height={h} rx={10} />
            <text x={n.x + 12} y={n.y + 24} className="part-name">{n.name}</text>
            {n.lines.map((line, i) => (
              <text key={i} x={n.x + 12} y={n.y + 44 + i * 16} className="part-does">{line}</text>
            ))}
          </g>
        ))}
        {/* Badges last, so they sit on top of the parts. Hover one for what the flow carries. */}
        {l.edges.map(e => (
          <g key={`b${e.n}`} className="badge">
            <title>{`${e.n}. ${e.label || 'no label'}`}</title>
            <circle cx={e.badge.x} cy={e.badge.y} r={10} />
            <text x={e.badge.x} y={e.badge.y + 4} textAnchor="middle">{e.n}</text>
          </g>
        ))}
      </svg>
      {onPlace && input.placed && (
        <button type="button" className="card-fold nodrag" onClick={() => onPlace(null)}>
          Reset layout
        </button>
      )}
    </>
  )
}

/** A sequence card as lifelines. A step anchored to code previews it on hover or focus, and opens that line when clicked. */
export function SequenceDiagram({ body, steps: given, evidence, citations, open }: { body: string; steps?: SequenceStepInput[]; evidence: string[]; citations: Record<string, CitationInfo>; open: (c: CitationInfo) => void }) {
  const steps = given ?? parseSequence(body).steps
  if (!steps.length) return null
  const l = layoutSequence(steps)
  const codeFor = (path?: string, line?: number) => {
    if (!path || !line) return undefined
    const id = evidence.find(e => e.startsWith('code:') && e.endsWith(`:${path}:${line}`))
    return id ? citations[id] : undefined
  }
  return (
    <svg className="sequence" viewBox={`0 0 ${l.width} ${l.height}`} role="img" aria-label={`${steps.length} steps`}>
      <defs>
        <marker id="seq-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0 0L10 5L0 10z" className="arrowhead" />
        </marker>
      </defs>
      {l.actors.map(a => (
        <g key={a.name} className="actor">
          <title>{a.name}</title>
          <rect x={a.box.x} y={a.box.y} width={a.box.w} height={a.box.h} rx={8} />
          <text x={a.x} y={29} textAnchor="middle">{a.label}</text>
          <line className="lifeline" x1={a.x} y1={l.lifeline.top} x2={a.x} y2={l.lifeline.bottom} />
        </g>
      ))}
      {l.steps.map(st => {
        const code = codeFor(st.path, st.line)
        const where = st.path ? ` (${st.path}${st.line ? `:${st.line}` : ', line not found'})` : ''
        return (
          <g
            key={st.n}
            className="step"
            {...(code
              ? {
                  'data-anchored': true,
                  role: 'button',
                  tabIndex: 0,
                  'aria-label': `${st.n}. ${st.label}${where}`,
                  ...previewProps(code),
                  onClick: () => open(code),
                  onKeyDown: (e: KeyboardEvent<SVGGElement>) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), open(code))
                }
              : {})}
          >
            {/* An anchored step previews its code instead of a native tooltip. */}
            {!code && <title>{`${st.n}. ${st.label}${where}`}</title>}
            {st.self ? (
              <path d={`M${st.x1} ${st.y} h30 v14 h-26`} markerEnd="url(#seq-arrow)" />
            ) : (
              <line x1={st.x1} y1={st.y} x2={st.x2 + (st.x2 > st.x1 ? -4 : 4)} y2={st.y} markerEnd="url(#seq-arrow)" />
            )}
            <text x={st.textX} y={st.y - 6} textAnchor="middle">{st.text}</text>
          </g>
        )
      })}
    </svg>
  )
}

/** A lifecycle card as a state diagram. A transition anchored to code previews it on hover or focus, and opens that line when clicked. */
export function StateDiagram({ body, lifecycle, evidence, citations, open }: { body: string; lifecycle?: LifecycleInput; evidence: string[]; citations: Record<string, CitationInfo>; open: (c: CitationInfo) => void }) {
  const parsed = lifecycle ?? parseLifecycle(body)
  if (!parsed.transitions.length) return null
  const l = layoutStates(parsed)
  const { w: W, h: H } = l.box
  const codeFor = (path?: string, line?: number) => {
    if (!path || !line) return undefined
    const id = evidence.find(e => e.startsWith('code:') && e.endsWith(`:${path}:${line}`))
    return id ? citations[id] : undefined
  }
  return (
    <svg className="states" viewBox={`0 0 ${l.width} ${l.height}`} role="img" aria-label={`${parsed.states.length} states and ${parsed.transitions.length} transitions`}>
      <defs>
        <marker id="state-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0 0L10 5L0 10z" className="arrowhead" />
        </marker>
      </defs>
      {l.start && (
        <g className="start">
          <title>Starts here</title>
          <circle cx={l.start.x} cy={l.start.y} r={7} />
          <path d={l.start.path} markerEnd="url(#state-arrow)" />
        </g>
      )}
      {l.edges.map(e => (
        <path key={`p${e.n}`} className="transition-line" d={e.d} markerEnd="url(#state-arrow)" />
      ))}
      {l.nodes.map(n => (
        <g key={n.name} className="state" data-final={n.final || undefined}>
          <title>{`${n.name}${n.initial ? ' (starts here)' : ''}${n.final ? ' (ends here)' : ''}`}</title>
          <rect x={n.x} y={n.y} width={W} height={H} rx={H / 2} />
          {n.final && <rect className="inner" x={n.x + 4} y={n.y + 4} width={W - 8} height={H - 8} rx={H / 2 - 4} />}
          <text x={n.x + W / 2} y={n.y + H / 2 + 4} textAnchor="middle">{n.label}</text>
        </g>
      ))}
      {/* Labels last, so they sit on top of the lines. */}
      {l.edges.map(e => {
        const code = codeFor(e.path, e.line)
        const what = `${e.from} → ${e.to}: ${e.trigger}${e.guard ? ` [if ${e.guard}]` : ''}`
        const where = e.path ? ` (${e.path}${e.line ? `:${e.line}` : ', line not found'})` : ''
        return (
          <g
            key={`l${e.n}`}
            className="transition"
            data-kind={e.kind}
            {...(code
              ? {
                  'data-anchored': true,
                  role: 'button',
                  tabIndex: 0,
                  'aria-label': `${what}${where}`,
                  ...previewProps(code),
                  onClick: () => open(code),
                  onKeyDown: (ev: KeyboardEvent<SVGGElement>) => (ev.key === 'Enter' || ev.key === ' ') && (ev.preventDefault(), open(code))
                }
              : {})}
          >
            {!code && <title>{`${what}${where}`}</title>}
            <text x={e.label.x} y={e.label.y} textAnchor="middle">{e.text}</text>
          </g>
        )
      })}
    </svg>
  )
}

/** For the data structures section's "Data model" card: the data cards beside it, with relations matched to cards by name. */
export function dataModelFor(items: Item[], lead: Item): EntityInput[] {
  if (lead.kind !== 'card') return []
  const cards = items.filter((i): i is Extract<Item, { kind: 'card' }> => i.kind === 'card' && i.role === 'data' && i.id !== lead.id && i.group === lead.group && i.title !== DATA_MODEL_TITLE)
  return cards.map(c => {
    const m = parseDataModel(c.body)
    const shape = /^Shape: (.*)$/m.exec(c.body)?.[1]
    return {
      id: c.id,
      name: c.title,
      fields: m.fields,
      note: shape,
      relations: m.relations.flatMap(r => {
        const to = cards.find(o => o.title.toLowerCase() === r.to.toLowerCase())
        return to ? [{ ...r, to: to.id }] : []
      })
    }
  })
}

/** Data structures as boxes listing their fields, relations as lines with how many on each end. A box goes to its card. */
export function DataModel({ entities, go }: { entities: EntityInput[]; go: (id: string) => void }) {
  const l = layoutEntities(entities)
  return (
    <svg className="data-model" viewBox={`0 0 ${l.width} ${l.height}`} role="img" aria-label={`Data model: ${entities.length} structures and ${l.edges.length} relations`}>
      {l.edges.map((r, i) => (
        <g key={i} className="relation">
          <title>{`${entities.find(e => e.id === r.from)?.name} → ${entities.find(e => e.id === r.to)?.name}`}</title>
          <path d={r.path} />
          {r.ends.map((x, j) => (
            <text key={j} className="cardinality" x={x.x} y={x.y} textAnchor={x.anchor}>{x.text}</text>
          ))}
          {r.label && <text className="relation-label" x={r.label.x} y={r.label.y} textAnchor="middle">{r.label.text}</text>}
        </g>
      ))}
      {l.entities.map(e => {
        const full = entities.find(x => x.id === e.id)!
        return (
          <g key={e.id} className="entity" onClick={() => go(e.id)}>
            <title>{`${full.name}${full.fields.length ? `\n${full.fields.map(f => `${f.name}: ${f.type}${f.note ? ` (${f.note})` : ''}`).join('\n')}` : ''}\nClick to go to its card`}</title>
            <rect x={e.x} y={e.y} width={e.w} height={e.h} rx={8} />
            <line x1={e.x} y1={e.y + 32} x2={e.x + e.w} y2={e.y + 32} />
            <text className="entity-name" x={e.x + 12} y={e.y + 21}>{e.name}</text>
            {e.rows.map((f, i) => (
              <text key={i} className="field" x={e.x + 12} y={e.y + 50 + i * 20}>
                {f.name}
                <tspan className="field-type">{` ${f.type}`}</tspan>
                {f.note && <tspan className="field-note">{` ${f.note}`}</tspan>}
              </text>
            ))}
            {e.more > 0 && <text className="field-note" x={e.x + 12} y={e.y + 50 + e.rows.length * 20}>{`… ${e.more} more`}</text>}
            {!e.rows.length && e.note && <text className="field-note" x={e.x + 12} y={e.y + 50}>{e.note}</text>}
          </g>
        )
      })}
    </svg>
  )
}

export type HeatTile = { id: string; name: string; files: number; additions: number; deletions: number; status?: string }

/** For the change map's heat-map card: the area cards in its section, with their numbers and standing. */
export function heatFor(items: Item[], lead: Item): HeatTile[] {
  if (lead.kind !== 'card') return []
  return items.flatMap(i => {
    if (i.kind !== 'card' || i.role !== 'area' || i.id === lead.id || i.group !== lead.group) return []
    const stats = areaStats(i.body)
    return stats ? [{ id: i.id, name: i.title, files: stats.files, additions: stats.additions, deletions: stats.deletions, status: i.status }] : []
  })
}

const STANDING: Record<string, string> = { defended: 'Defended', shaky: 'Shaky', cant_explain: "Can't explain" }

/** One tile per area, sized by lines changed and coloured by how it was defended. A tile takes you to its card. */
export function HeatMap({ tiles, go, offer }: { tiles: HeatTile[]; go: (id: string) => void; offer?: (area: string) => void }) {
  const { w: W, h: H } = HEAT_SHAPE
  const laid = layoutTreemap(tiles.map(t => ({ id: t.id, value: t.additions + t.deletions })), W, H)
  return (
    <svg className="heat" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${tiles.length} areas by lines changed`}>
      {laid.map(r => {
        const t = tiles.find(x => x.id === r.id)!
        const roomy = r.w > 90 && r.h > 44
        return (
          <g key={r.id} className="tile" data-status={t.status ?? 'unasked'} onClick={() => { go(r.id); offer?.(t.name) }}>
            <title>{`${t.name}\n${t.files} file${t.files === 1 ? '' : 's'}, +${t.additions} −${t.deletions}\n${t.status ? STANDING[t.status] : 'Not asked yet'}\nClick to go to its card${offer ? ', and to offer it as a filter' : ''}`}</title>
            <rect x={r.x + 2} y={r.y + 2} width={Math.max(0, r.w - 4)} height={Math.max(0, r.h - 4)} rx={6} />
            {roomy && (
              <>
                <text x={r.x + 10} y={r.y + 22} className="tile-name">{t.name.length * 7.5 > r.w - 16 ? `…${t.name.slice(-Math.max(4, Math.floor((r.w - 24) / 7.5)))}` : t.name}</text>
                <text x={r.x + 10} y={r.y + 40} className="tile-stat">{`+${t.additions} −${t.deletions}`}</text>
              </>
            )}
          </g>
        )
      })}
    </svg>
  )
}

export type ImpactCard = { id: string; area: string; places: number; imports: number; into: Array<{ area: string; n: number }> }

/** For System impact's graph card: the "Depends on it" cards in its section, and the area cards they reach. */
export function impactFor(items: Item[], lead: Item): { cards: ImpactCard[]; areaCard: Record<string, string> } {
  if (lead.kind !== 'card') return { cards: [], areaCard: {} }
  const cards = items.flatMap(i => {
    if (i.kind !== 'card' || i.role !== 'impact' || i.id === lead.id || i.group !== lead.group) return []
    const stats = impactStats(i.title, i.body)
    return stats && stats.into.length ? [{ id: i.id, ...stats }] : []
  })
  const areaCard: Record<string, string> = {}
  for (const i of items) if (i.kind === 'card' && i.role === 'area' && i.title !== HEAT_TITLE) areaCard[i.title] = i.id
  return { cards, areaCard }
}

/** Outside areas that depend on the change, joined to the changed areas they use. Each box goes to its card. */
export function ImpactGraph({ cards, areaCard, go, offer }: { cards: ImpactCard[]; areaCard: Record<string, string>; go: (id: string) => void; offer?: (area: string) => void }) {
  const l = layoutImpact(cards)
  const { w, h } = l.box
  return (
    <svg className="impact" viewBox={`0 0 ${l.width} ${l.height}`} role="img" aria-label={`${cards.length} areas depend on ${l.inside.length} changed areas`}>
      <defs>
        <marker id="impact-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="10" markerHeight="10" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
          <path d="M0 0L10 5L0 10z" className="arrowhead" />
        </marker>
      </defs>
      {l.edges.map(e => (
        <path key={`${e.from}>${e.to}`} className="use" d={e.path} strokeWidth={e.width} markerEnd="url(#impact-arrow)">
          <title>{`${l.outside.find(o => o.id === e.from)?.name} → ${e.to}: ${e.n} place${e.n === 1 ? '' : 's'}`}</title>
        </path>
      ))}
      {l.outside.map(o => (
        <g key={o.id} className="dep" onClick={() => { go(o.id); offer?.(o.name) }}>
          <title>{`${o.name}: ${o.places} place${o.places === 1 ? '' : 's'} depend on the change${o.imports ? `, ${o.imports} by import` : ', found by name only'}\nClick to go to its card`}</title>
          <rect x={o.x} y={o.y} width={w} height={h} rx={8} data-by-name={o.imports ? undefined : true} />
          <text x={o.x + 12} y={o.y + 22} className="node-name">{o.name.length > 28 ? `…${o.name.slice(-27)}` : o.name}</text>
          <text x={o.x + 12} y={o.y + 40} className="node-stat">{`${o.places} place${o.places === 1 ? '' : 's'}${o.imports ? ` · ${o.imports} by import` : ' · by name only'}`}</text>
        </g>
      ))}
      {l.inside.map(i => {
        const card = areaCard[i.name]
        return (
          <g key={i.name} className="changed" data-linked={card ? true : undefined} onClick={() => { if (card) go(card); offer?.(i.name) }}>
            <title>{`${i.name}: changed here; ${i.n} place${i.n === 1 ? '' : 's'} outside use it${card ? '\nClick to go to its card' : ''}`}</title>
            <rect x={i.x} y={i.y} width={w} height={h} rx={8} />
            <text x={i.x + 12} y={i.y + 22} className="node-name">{i.name.length > 28 ? `…${i.name.slice(-27)}` : i.name}</text>
            <text x={i.x + 12} y={i.y + 40} className="node-stat">{`changed · used by ${i.n}`}</text>
          </g>
        )
      })}
    </svg>
  )
}

export type Episode = { id: string; label: string; stats: ReturnType<typeof episodeStats> }

/** For the timeline's strip card: the day cards in its section, in board order (left to right, top to bottom). */
export function timelineFor(items: Item[], lead: Item): Episode[] {
  if (lead.kind !== 'card') return []
  return items
    .filter((i): i is Extract<Item, { kind: 'card' }> => i.kind === 'card' && i.role === 'timeline' && i.id !== lead.id && i.group === lead.group)
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map(c => ({ id: c.id, label: c.title, stats: episodeStats(c.body) }))
}

/** Activity by day and kind: a column per day, a lane per kind, dots sized by count. A column goes to its day. */
export function TimelineStrip({ episodes, go }: { episodes: Episode[]; go: (id: string) => void }) {
  const l = layoutTimeline(episodes)
  return (
    <svg className="strip" viewBox={`0 0 ${l.width} ${l.height}`} role="img" aria-label={`Activity over ${episodes.length} periods`}>
      {l.lanes.map(lane => (
        <g key={lane.key} className="lane">
          <line x1={140} x2={l.width - 10} y1={lane.y} y2={lane.y} />
          <text x={10} y={lane.y + 4}>{lane.label}</text>
        </g>
      ))}
      {l.columns.map(c => (
        <g key={c.id} className="period" onClick={() => go(c.id)}>
          <title>{`${c.label}\n${c.dots.map(d => `${d.n} ${LANES.find(x => x.key === d.key)!.label.toLowerCase()}`).join(', ') || 'no activity counted'}\nClick to go to this day`}</title>
          <rect x={c.x - 56} y={4} width={112} height={l.height - 8} rx={8} className="hit" />
          <text x={c.x} y={24} textAnchor="middle" className="period-label">{c.label.replace(/^week of /, 'wk ')}</text>
          {c.dots.map(d => (
            <g key={d.key} className="dot" data-lane={d.key}>
              <circle cx={c.x} cy={d.y} r={d.r} />
              <text x={c.x} y={d.y + 4} textAnchor="middle">{d.n}</text>
            </g>
          ))}
        </g>
      ))}
    </svg>
  )
}

export type ComparedDecision = { id: string; title: string; matrix: OptionsMatrix; redFlag: boolean }

/** For the Decisions section's matrix card: the decision cards in its section that carry a matrix, in board order. */
export function optionsFor(items: Item[], lead: Item): ComparedDecision[] {
  if (lead.kind !== 'card') return []
  return items
    .filter((i): i is Extract<Item, { kind: 'card' }> => i.kind === 'card' && i.role === 'decision' && i.id !== lead.id && i.group === lead.group)
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .flatMap(c => {
      const matrix = parseOptions(c.body)
      return matrix ? [{ id: c.id, title: c.title, matrix, redFlag: /Red flag: the agent picked it/.test(c.body) }] : []
    })
}

const RATING_MARK = { good: '●', ok: '◐', poor: '○' } as const

/** One matrix per decision: options across (the chosen one outlined), criteria down. A decision's title goes to its card. */
export function OptionsMatrices({ decisions, go }: { decisions: ComparedDecision[]; go: (id: string) => void }) {
  const l = layoutOptions(decisions)
  return (
    <svg className="options" viewBox={`0 0 ${l.width} ${l.height}`} role="img" aria-label={`${decisions.length} decision${decisions.length === 1 ? '' : 's'} compared option by option`}>
      {l.blocks.map(b => (
        <g key={b.id} className="decision-matrix">
          <g className="decision-title" role="button" tabIndex={0} aria-label={`${b.title}: go to its card`} onClick={() => go(b.id)} onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), go(b.id))}>
            <title>{`${decisions.find(d => d.id === b.id)?.title}\nClick to go to its card`}</title>
            <rect className="hit" x={14} y={b.y} width={l.width - 28} height={24} rx={6} />
            <text x={20} y={b.y + 17}>{b.title}</text>
            {b.redFlag && (
              <text x={l.width - 20} y={b.y + 17} textAnchor="end" className="red-flag">⚑ the agent picked it</text>
            )}
          </g>
          {b.rows.map((r, i) => (
            <g key={r.criterion} className="criterion">
              <rect className="row-band" data-odd={i % 2 ? true : undefined} x={20} y={r.y} width={l.width - 40} height={r.h} />
              {r.label.map((line, k) => (
                <text key={k} x={28} y={r.y + (r.label.length > 1 ? 15 : 23) + k * 14} className="criterion-name">{line}</text>
              ))}
              {r.cells.map(c => (
                <g key={c.option} className="cell" data-rating={c.rating ?? 'none'}>
                  <title>{`${c.option} on ${r.criterion}: ${c.rating ?? 'not assessed'}${c.note ? `, ${c.note}` : ''}`}</title>
                  <text x={c.x + 10} y={r.y + 23}>{c.rating ? `${RATING_MARK[c.rating]} ${c.text}` : c.text}</text>
                </g>
              ))}
            </g>
          ))}
          {b.header.map(h => (
            <g key={h.name} className="option" data-chosen={h.chosen ? true : undefined} data-inferred={h.inferred ? true : undefined}>
              <title>{`${h.name}${h.chosen ? ' (chosen)' : ''}${h.inferred ? '\nNo evidence backs this option: inferred' : ''}`}</title>
              {h.lines.map((line, k) => (
                <text key={k} x={h.x + 10} y={h.y + (h.lines.length > 1 ? 17 : 26) + k * 15}>{line}</text>
              ))}
            </g>
          ))}
          {b.chosen && <rect className="chosen" x={b.chosen.x + 2} y={b.chosen.y + 2} width={b.chosen.w - 4} height={b.chosen.h - 4} rx={8} />}
        </g>
      ))}
    </svg>
  )
}

export type PlacedRisk = { id: string; title: string; kind: RiskKind; likelihood?: Level; impact?: Level }
const KIND_PREFIX = /^(Risk|Loose end|Follow-up): /

/** For the risks section's grid card: the risk, loose-end and follow-up cards in its section, in board order. */
export function risksFor(items: Item[], lead: Item): PlacedRisk[] {
  if (lead.kind !== 'card') return []
  return items
    .filter((i): i is Extract<Item, { kind: 'card' }> => i.kind === 'card' && (i.role === 'risk' || i.role === 'loose_end' || i.role === 'follow_up') && i.id !== lead.id && i.group === lead.group)
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map(c => ({ id: c.id, title: c.title.replace(KIND_PREFIX, ''), kind: c.role as RiskKind, ...riskLevels(c.body) }))
}

const KIND_NAME = { risk: 'Risk', loose_end: 'Loose end', follow_up: 'Follow-up' } as const

/** Likelihood across, impact up; each risk a numbered dot with its name. A dot goes to its card. */
export function RiskMatrix({ risks, go }: { risks: PlacedRisk[]; go: (id: string) => void }) {
  const l = layoutRiskMatrix(risks)
  return (
    <svg className="risk-grid" viewBox={`0 0 ${l.width} ${l.height}`} role="img" aria-label={`${l.dots.length} of ${risks.length} risks placed by likelihood and impact`}>
      {l.cells.map(c => (
        <rect key={`${c.likelihood}/${c.impact}`} className="zone" data-heat={c.heat} x={c.x + 2} y={c.y + 2} width={c.w - 4} height={c.h - 4} rx={8} />
      ))}
      {l.xTicks.map(t => (
        <text key={`x${t.label}`} x={t.x} y={t.y} textAnchor="middle" className="tick">{t.label}</text>
      ))}
      {l.yTicks.map(t => (
        <text key={`y${t.label}`} x={t.x} y={t.y} textAnchor="end" className="tick">{t.label}</text>
      ))}
      <text x={l.xTitle.x} y={l.xTitle.y} textAnchor="middle" className="axis">Likelihood →</text>
      <text x={l.yTitle.x} y={l.yTitle.y} className="axis">↑ Impact</text>
      {l.dots.map(d => (
        <g key={d.id} className="risk-dot" data-kind={d.kind} role="button" tabIndex={0} aria-label={`${d.n}. ${KIND_NAME[d.kind]}: ${d.title}`} onClick={() => go(d.id)} onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), go(d.id))}>
          <title>{`${d.n}. ${KIND_NAME[d.kind]}: ${d.title}\nClick to go to its card`}</title>
          {d.kind === 'follow_up' ? <rect x={d.x - 9} y={d.y - 9} width={18} height={18} rx={3} /> : <circle cx={d.x} cy={d.y} r={9} />}
          <text x={d.x} y={d.y + 4} textAnchor="middle" className="dot-n">{d.n}</text>
          <text x={d.x + 16} y={d.y + 4} className="dot-label">{d.label}</text>
        </g>
      ))}
      {l.more.map(m => (
        <text key={`${m.x}/${m.y}`} x={m.x} y={m.y} className="more">{m.text}</text>
      ))}
    </svg>
  )
}

/** A diff card: its summary line, then the hunks side by side, old on the left and new on the right. */
export function DiffView({ body }: { body: string }) {
  const [summary, ...rest] = body.split('\n')
  const patch = rest.join('\n')
  const { hunks } = splitHunks(patch, 10, 400)
  const cut = rest.at(-1) === '… more in the commit'
  const cell = (side: { n: number; text: string; changed: boolean } | undefined, kind: 'del' | 'add') =>
    side ? (
      <>
        <td className="ln">{side.n}</td>
        <td className={`code${side.changed ? ` ${kind}` : ''}`}>{side.text || ' '}</td>
      </>
    ) : (
      <>
        <td className="ln" />
        <td className="code none" />
      </>
    )
  return (
    <div className="diff-view">
      <p className="diff-summary">{summary}</p>
      <table className="split">
        <colgroup>
          <col className="ln-col" />
          <col />
          <col className="ln-col" />
          <col />
        </colgroup>
        <thead>
          <tr>
            <th colSpan={2}>Before</th>
            <th colSpan={2}>After</th>
          </tr>
        </thead>
        <tbody>
          {hunks.map((h, i) => [
            <tr key={`h${i}`} className="hunk">
              <td colSpan={4}>{h.header}</td>
            </tr>,
            ...h.rows.map((r, j) => (
              <tr key={`${i}.${j}`}>
                {cell(r.old, 'del')}
                {cell(r.new, 'add')}
              </tr>
            ))
          ])}
        </tbody>
      </table>
      {cut && <p className="diff-summary">More in the commit: open its source below.</p>}
    </div>
  )
}
