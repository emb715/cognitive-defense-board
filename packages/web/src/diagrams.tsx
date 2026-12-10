import {
  DATA_MODEL_TITLE,
  HEAT_SHAPE,
  HEAT_TITLE,
  LANES,
  areaStats,
  episodeStats,
  impactStats,
  layoutEntities,
  layoutFlow,
  layoutImpact,
  layoutStates,
  layoutTimeline,
  layoutSequence,
  layoutTreemap,
  parseDataModel,
  parseLifecycle,
  parseSequence,
  type EntityInput,
  type FlowInput
} from '../../core/src/diagrams.ts'
import { splitHunks } from '../../core/src/defense/diffs.ts'
import type { KeyboardEvent } from 'react'
import type { Item } from '../../core/src/types.ts'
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
    if (parts.length) out.set(lead.id, { parts: parts.map(p => ({ id: p.id, name: p.title, does: p.body.split('\nArea:')[0]! })), flows: flows.map(f => ({ from: f.from, to: f.to, label: f.label ?? '' })) })
  }
  return out
}

export function FlowDiagram({ input }: { input: FlowInput }) {
  const l = layoutFlow(input)
  const { w, h } = l.box
  return (
    <svg className="diagram" viewBox={`0 0 ${l.width} ${l.height}`} role="img" aria-label={`How it works: ${input.parts.length} parts and ${input.flows.length} flows`}>
      <defs>
        <marker id="flow-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0 0L10 5L0 10z" className="arrowhead" />
        </marker>
      </defs>
      {l.edges.map(e => (
        <path key={`e${e.n}`} className="flow" d={e.path} markerEnd="url(#flow-arrow)" />
      ))}
      {l.nodes.map(n => (
        <g key={n.id} className="part">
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
  )
}

/** A sequence card as lifelines. A step anchored to code previews it on hover or focus, and opens that line when clicked. */
export function SequenceDiagram({ body, evidence, citations, open }: { body: string; evidence: string[]; citations: Record<string, CitationInfo>; open: (c: CitationInfo) => void }) {
  const { steps } = parseSequence(body)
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
export function StateDiagram({ body, evidence, citations, open }: { body: string; evidence: string[]; citations: Record<string, CitationInfo>; open: (c: CitationInfo) => void }) {
  const parsed = parseLifecycle(body)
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
export function HeatMap({ tiles, go }: { tiles: HeatTile[]; go: (id: string) => void }) {
  const { w: W, h: H } = HEAT_SHAPE
  const laid = layoutTreemap(tiles.map(t => ({ id: t.id, value: t.additions + t.deletions })), W, H)
  return (
    <svg className="heat" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${tiles.length} areas by lines changed`}>
      {laid.map(r => {
        const t = tiles.find(x => x.id === r.id)!
        const roomy = r.w > 90 && r.h > 44
        return (
          <g key={r.id} className="tile" data-status={t.status ?? 'unasked'} onClick={() => go(r.id)}>
            <title>{`${t.name}\n${t.files} file${t.files === 1 ? '' : 's'}, +${t.additions} −${t.deletions}\n${t.status ? STANDING[t.status] : 'Not asked yet'}\nClick to go to its card`}</title>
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
export function ImpactGraph({ cards, areaCard, go }: { cards: ImpactCard[]; areaCard: Record<string, string>; go: (id: string) => void }) {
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
        <g key={o.id} className="dep" onClick={() => go(o.id)}>
          <title>{`${o.name}: ${o.places} place${o.places === 1 ? '' : 's'} depend on the change${o.imports ? `, ${o.imports} by import` : ', found by name only'}\nClick to go to its card`}</title>
          <rect x={o.x} y={o.y} width={w} height={h} rx={8} data-by-name={o.imports ? undefined : true} />
          <text x={o.x + 12} y={o.y + 22} className="node-name">{o.name.length > 28 ? `…${o.name.slice(-27)}` : o.name}</text>
          <text x={o.x + 12} y={o.y + 40} className="node-stat">{`${o.places} place${o.places === 1 ? '' : 's'}${o.imports ? ` · ${o.imports} by import` : ' · by name only'}`}</text>
        </g>
      ))}
      {l.inside.map(i => {
        const card = areaCard[i.name]
        return (
          <g key={i.name} className="changed" data-linked={card ? true : undefined} onClick={card ? () => go(card) : undefined}>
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
