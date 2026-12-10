import type { KeyboardEvent } from 'react'
import { THREAT_TITLE, layoutContext, layoutThreat, parseContext, threatOf, type ContextInput, type ThreatInput } from '../../core/src/context-diagrams.ts'
import type { Item } from '../../core/src/types.ts'

/**
 * Where the change sits, drawn from the board's own cards (same geometry as the defense brief,
 * core/src/context-diagrams.ts): the threat model from the boundary cards beside it, and the
 * system context from its own card's lines.
 */

type Card = Extract<Item, { kind: 'card' }>

/** For the threat model card: the boundary cards in its section, each as an input crossing into a zone. */
export function threatFor(items: Item[], lead: Item): ThreatInput[] {
  if (lead.kind !== 'card') return []
  return items
    .filter((i): i is Card => i.kind === 'card' && i.role === 'boundary' && i.id !== lead.id && i.group === lead.group && i.title !== THREAT_TITLE)
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .flatMap(c => threatOf(c) ?? [])
}

/** The context a system context card draws, if its lines name one. */
export function contextFor(item: Item): ContextInput | undefined {
  return item.kind === 'card' && item.role === 'context' ? parseContext(item.body) ?? undefined : undefined
}

const activate = (go: () => void) => ({
  role: 'button',
  tabIndex: 0,
  onClick: go,
  onKeyDown: (e: KeyboardEvent<SVGGElement>) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), go())
})

/** Trusted zones as dashed regions, actors outside, each input an arrow crossing in with its check. An input goes to its card. */
export function ThreatModel({ inputs, go }: { inputs: ThreatInput[]; go: (id: string) => void }) {
  const l = layoutThreat(inputs)
  const gaps = l.inputs.filter(i => i.gap).length
  return (
    <svg className="threat" viewBox={`0 0 ${l.width} ${l.height}`} role="img" aria-label={`Threat model: ${inputs.length} untrusted input${inputs.length === 1 ? '' : 's'} into ${l.zones.length} trusted zone${l.zones.length === 1 ? '' : 's'}, ${gaps} with a gap`}>
      <defs>
        {['threat-arrow', 'threat-arrow-gap'].map(id => (
          <marker key={id} id={id} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0 0L10 5L0 10z" className="arrowhead" />
          </marker>
        ))}
      </defs>
      {l.zones.map(z => (
        <g key={z.name} className="zone">
          <rect x={z.x} y={z.y} width={z.w} height={z.h} rx={14} />
          <text x={z.x + 14} y={z.y + 22} className="zone-name">{z.name}</text>
          <text x={z.x + z.w - 14} y={z.y + 22} textAnchor="end" className="zone-tag">trusted</text>
        </g>
      ))}
      {l.actors.map(a => (
        <g key={a.name} className="hostile">
          <title>{`${a.name}: outside the trust boundary`}</title>
          <rect x={a.x} y={a.y} width={a.w} height={a.h} rx={22} />
          <text x={a.x + a.w / 2} y={a.y + 29} textAnchor="middle" className="node-name">{a.name}</text>
        </g>
      ))}
      {l.inputs.map((i, n) => {
        const t = inputs[n]!
        const tip = `${t.actor} → ${t.zone}: ${t.crosses}\nStopped by: ${t.check || 'no check'}${t.gap ? `\nGap: ${t.gap}` : ''}`
        return (
          <g key={i.id} className="input" data-gap={i.gap || undefined} aria-label={tip.replace(/\n/g, '. ')} {...activate(() => go(i.id))}>
            <title>{`${tip}\nClick to go to its card`}</title>
            <path d={i.path} markerEnd={`url(#threat-arrow${i.gap ? '-gap' : ''})`} />
            <circle cx={i.gate.x} cy={i.gate.y} r={5} />
            <text x={i.label.x} y={i.label.y} textAnchor="end" className="check">{i.label.text}</text>
            <rect x={i.box.x} y={i.box.y} width={i.box.w} height={i.box.h} rx={8} />
            <text x={i.box.x + 10} y={i.box.y + 25} className="node-stat">{i.box.text}</text>
          </g>
        )
      })}
    </svg>
  )
}

/** C4 levels 1 and 2: people on top, the system's containers in a dashed boundary (changed ones highlighted), neighbours on the right. */
export function ContextDiagram({ input }: { input: ContextInput }) {
  const l = layoutContext(input)
  const changed = input.containers.filter(k => k.changed).length
  const box = (b: (typeof l.people)[number], kind: string, tip: string, key: string, highlight?: boolean) => (
    <g key={key} className={kind} data-changed={highlight || undefined}>
      <title>{tip}</title>
      <rect x={b.x} y={b.y} width={b.w} height={b.h} rx={kind === 'c4-person' ? 22 : 10} />
      <text x={b.x + 12} y={b.y + 24} className="node-name">{b.name}</text>
      {b.lines.map((line, i) => (
        <text key={i} x={b.x + 12} y={b.y + 44 + i * 15} className="node-stat">{line}</text>
      ))}
    </g>
  )
  const s = l.system
  return (
    <svg className="c4" viewBox={`0 0 ${l.width} ${l.height}`} role="img" aria-label={`System context: ${input.system.name || 'the system'}, ${input.containers.length} containers, ${changed} changed`}>
      <defs>
        <marker id="c4-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0 0L10 5L0 10z" className="arrowhead" />
        </marker>
      </defs>
      <g className="c4-system">
        <title>{`${input.system.name}${input.system.does ? `: ${input.system.does}` : ''}`}</title>
        <rect x={s.x} y={s.y} width={s.w} height={s.h} rx={16} />
        <text x={s.x + 16} y={s.y + 26} className="node-name">{s.name}</text>
        {s.lines.map((line, i) => (
          <text key={i} x={s.x + 16} y={s.y + 46 + i * 15} className="node-stat">{line}</text>
        ))}
      </g>
      {l.edges.map((e, i) => (
        <path key={i} className="c4-edge" d={e.path} markerEnd="url(#c4-arrow)">
          <title>{`${e.from} → ${e.to}`}</title>
        </path>
      ))}
      {l.people.map((b, i) => box(b, 'c4-person', `${input.people[i]!.name}: ${input.people[i]!.does}`, `p${i}`))}
      {l.containers.map((b, i) => box(b, 'c4-container', `${input.containers[i]!.name}${b.changed ? ' (changed here)' : ''}: ${input.containers[i]!.does}`, `c${i}`, b.changed))}
      {l.externals.map((b, i) => box(b, 'c4-external', `${input.externals[i]!.name}: ${input.externals[i]!.does}`, `e${i}`))}
    </svg>
  )
}
