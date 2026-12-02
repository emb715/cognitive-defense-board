import { layoutFlow, layoutSequence, parseSequence, type FlowInput } from '../../core/src/diagrams.ts'
import type { Item } from '../../core/src/types.ts'
import type { CitationInfo } from './api.ts'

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

/** A sequence card as lifelines. A step anchored to code opens that line when clicked. */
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
          <g key={st.n} className="step" data-anchored={code ? true : undefined} onClick={code ? () => open(code) : undefined}>
            <title>{`${st.n}. ${st.label}${where}${code ? '\nClick to open the code' : ''}`}</title>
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
