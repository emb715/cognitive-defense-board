import { cardinalityEnds, layoutEntities, layoutFlow, layoutRiskMatrix, layoutSequence, layoutStates, parseOptions, riskLevels, type EntityInput, type OptionsMatrix, type RiskKind } from '../diagrams.ts'
import { layoutContext, layoutThreat, noCheck, type ContextInput } from '../context-diagrams.ts'
import { splitTerms, type Term } from '../glossary.ts'
import type { DiffRow } from './diffs.ts'
import type { AnswerItem, AnswerKey, AnswerSection, Cited, Diagram, GlossaryView, LifecycleView, SequenceView, ThreatView } from './answers.ts'

/**
 * The defense brief: one page to read before a review. Where you stand on the whiteboard test,
 * then each of the five questions with the board's answer drawn out (a diagram, decision cards,
 * tables), who said what behind each decision, your own latest answer and what it missed, system
 * impact and churn as charts, and exactly what to re-read. Self-contained HTML, no scripts.
 */

const esc = (text: unknown) => String(text ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!)
const STATUS = { defended: 'Defended', shaky: 'Shaky', cant_explain: "Can't explain", unasked: 'Not asked yet' } as const
const day = (at: number) => new Date(at).toISOString().slice(0, 10)
const pct = (n: number) => `${Math.round(n * 100)}%`

function cites(list: Cited[], inferred: boolean): string {
  if (inferred) return '<p class="cites"><span class="cite inferred" title="No evidence backs this">inferred</span></p>'
  if (list.length === 0) return ''
  return `<p class="cites">${list
    .slice(0, 8)
    .map(c => {
      const mark = c.studied ? ' studied' : ''
      return c.href?.startsWith('https://')
        ? `<a class="cite${mark}" href="${esc(c.href)}" rel="noreferrer noopener" title="${esc(c.title)}">${esc(c.label)}</a>`
        : `<code class="cite${mark}" title="${esc(c.open ?? c.title)}">${esc(c.label)}</code>`
    })
    .join('')}${list.length > 8 ? `<span class="cite more">+${list.length - 8}</span>` : ''}</p>`
}

/** Who said what behind an answer: the person's words, Claude's, or a reviewer's. */
function quotes(list: Cited[]): string {
  const said = list.filter(c => c.quote && c.speaker && c.speaker !== 'unknown').slice(0, 3)
  if (!said.length) return ''
  return `<div class="quotes">${said
    .map(c => `<blockquote class="quote ${esc(c.speaker)}"><span class="who">${c.speaker === 'you' ? 'You said' : c.speaker === 'Claude' ? 'Claude said' : 'A reviewer said'}</span>${esc(c.quote)}</blockquote>`)
    .join('')}</div>`
}

function yours(item: AnswerItem): string {
  const l = item.latest
  if (!l) return item.prompt ? `<details class="yours empty"><summary>Your answer: not asked yet</summary><p class="muted">The drill asks: ${esc(item.prompt)}</p></details>` : ''
  const g = l.grade
  const list = (title: string, xs: string[], cls = '') => (xs.length ? `<div class="${cls}"><strong>${title}</strong><ul>${xs.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : '')
  return `<details class="yours ${g.verdict}"><summary>Your answer · <span class="status ${g.verdict}">${STATUS[g.verdict]}</span> · ${pct(g.score)}</summary>
<p class="muted">${esc(item.prompt ?? '')}</p>
<blockquote class="answer">${esc(l.answer)}</blockquote>
${g.feedback ? `<p>${esc(g.feedback)}</p>` : ''}
${list('Red flag', g.redFlags ?? [], 'flag')}${list('Missed', g.missed)}${list('Contradicted by the evidence', g.wrong, 'flag')}${list('Covered', g.covered)}
</details>`
}

// --- the five ------------------------------------------------------------------------------------

/** Parts in layers by how data flows (sources on the left), flows as numbered curves. */
export function diagramSvg(d: Diagram): string {
  const l = layoutFlow(d)
  const { w: W, h: H } = l.box
  // A numbered badge on each curve; the list under the diagram says what each flow carries.
  const edges = l.edges
    .map(e => `<path class="edge" d="${e.path}" marker-end="url(#arrow)"/><g class="badge"><title>${e.n}. ${esc(e.label)}</title><circle cx="${e.badge.x}" cy="${e.badge.y}" r="10"/><text x="${e.badge.x}" y="${e.badge.y + 4}" text-anchor="middle">${e.n}</text></g>`)
    .join('')
  const nodes = l.nodes
    .map(n => {
      const part = d.parts.find(p => p.id === n.id)!
      return `<g class="node"><rect x="${n.x}" y="${n.y}" width="${W}" height="${H}" rx="10"/><text x="${n.x + 12}" y="${n.y + 24}" class="node-name">${esc(n.name)}</text>${n.lines
        .map((line, i) => `<text x="${n.x + 12}" y="${n.y + 44 + i * 16}" class="node-does">${esc(line)}</text>`)
        .join('')}<title>${esc(part.name)}: ${esc(part.does)}</title></g>`
    })
    .join('')
  return `<svg class="diagram" viewBox="0 0 ${l.width} ${l.height}" role="img" aria-label="How it works: ${d.parts.length} parts and ${d.flows.length} flows"><defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" class="arrowhead"/></marker></defs>${edges}${nodes}</svg>`
}

/** The system context (C4 levels 1 and 2): people on top, the system's containers inside a dashed boundary, neighbours on the right. */
export function contextSvg(c: ContextInput): string {
  const l = layoutContext(c)
  const box = (b: { name: string; lines: string[]; x: number; y: number; w: number; h: number }, cls: string, tip: string) =>
    `<g class="${cls}"><rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="${cls === 'c4-person' ? 22 : 10}"/><text x="${b.x + 12}" y="${b.y + 24}" class="node-name">${esc(b.name)}</text>${b.lines
      .map((line, i) => `<text x="${b.x + 12}" y="${b.y + 44 + i * 15}" class="node-does">${esc(line)}</text>`)
      .join('')}<title>${esc(tip)}</title></g>`
  const sys = l.system
  const system = `<g class="c4-system"><rect x="${sys.x}" y="${sys.y}" width="${sys.w}" height="${sys.h}" rx="16"/><text x="${sys.x + 16}" y="${sys.y + 26}" class="node-name">${esc(sys.name)}</text>${sys.lines
    .map((line, i) => `<text x="${sys.x + 16}" y="${sys.y + 46 + i * 15}" class="node-does">${esc(line)}</text>`)
    .join('')}<title>${esc(`${c.system.name}${c.system.does ? `: ${c.system.does}` : ''}`)}</title></g>`
  const edges = l.edges.map(e => `<path class="edge" d="${e.path}" marker-end="url(#c4-arrow)"/>`).join('')
  return `<svg class="diagram c4" viewBox="0 0 ${l.width} ${l.height}" role="img" aria-label="System context: ${esc(c.system.name)}, ${c.containers.length} containers, ${c.containers.filter(k => k.changed).length} changed"><defs><marker id="c4-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" class="arrowhead"/></marker></defs>${system}${edges}${l.people
    .map((b, i) => box(b, 'c4-person', `${c.people[i]!.name}: ${c.people[i]!.does}`))
    .join('')}${l.containers.map((b, i) => box(b, b.changed ? 'c4-container changed' : 'c4-container', `${c.containers[i]!.name}${b.changed ? ' (changed here)' : ''}: ${c.containers[i]!.does}`)).join('')}${l.externals
    .map((b, i) => box(b, 'c4-external', `${c.externals[i]!.name}: ${c.externals[i]!.does}`))
    .join('')}</svg>`
}

/** The threat model: trusted zones as dashed regions, actors outside, each input crossing in with the check that stops it. Red: no check or a known gap. */
export function threatSvg(t: ThreatView, link?: (i: number) => string): string {
  const l = layoutThreat(t.inputs)
  const zones = l.zones
    .map(z => `<g class="zone"><rect x="${z.x}" y="${z.y}" width="${z.w}" height="${z.h}" rx="14"/><text x="${z.x + 14}" y="${z.y + 22}" class="zone-name">${esc(z.name)}</text><text x="${z.x + z.w - 14}" y="${z.y + 22}" text-anchor="end" class="zone-tag">trusted</text></g>`)
    .join('')
  const actors = l.actors.map(a => `<g class="hostile"><rect x="${a.x}" y="${a.y}" width="${a.w}" height="${a.h}" rx="22"/><text x="${a.x + a.w / 2}" y="${a.y + 29}" text-anchor="middle" class="node-name">${esc(a.name)}</text><title>${esc(a.name)}: outside the trust boundary</title></g>`).join('')
  const inputs = l.inputs
    .map((i, n) => {
      const src = t.inputs[n]!
      const g = `<g class="input${i.gap ? ' gap' : ''}"><path d="${i.path}" marker-end="url(#threat-arrow${i.gap ? '-gap' : ''})"/><circle cx="${i.gate.x}" cy="${i.gate.y}" r="5"/><text x="${i.label.x}" y="${i.label.y}" text-anchor="end" class="check">${esc(i.label.text)}</text><rect x="${i.box.x}" y="${i.box.y}" width="${i.box.w}" height="${i.box.h}" rx="8"/><text x="${i.box.x + 10}" y="${i.box.y + 25}" class="node-does">${esc(i.box.text)}</text><title>${esc(`${src.actor} → ${src.zone}: ${src.crosses}\nStopped by: ${src.check || 'no check'}${src.gap ? `\nGap: ${src.gap}` : ''}`)}</title></g>`
      return link ? `<a href="${esc(link(n))}" target="_self">${g}</a>` : g
    })
    .join('')
  const head = (id: string) => `<marker id="${id}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z"/></marker>`
  return `<svg class="diagram threat" viewBox="0 0 ${l.width} ${l.height}" role="img" aria-label="Threat model: ${t.inputs.length} untrusted inputs into ${l.zones.length} trusted zones, ${l.inputs.filter(i => i.gap).length} with a gap"><defs>${head('threat-arrow')}${head('threat-arrow-gap')}</defs>${zones}${actors}${inputs}</svg>`
}

/** The glossary: each term and what it means here. */
function glossary(g: GlossaryView | null | undefined): string {
  if (!g?.terms.length) return ''
  return `<section id="glossary"><h2>Glossary</h2><dl class="glossary">${g.terms.map(t => `<dt>${esc(t.term)}</dt><dd>${esc(t.meaning)}</dd>`).join('')}</dl>${cites(g.evidence, g.evidence.length === 0)}</section>`
}

/** Where none of these tags is open, a glossary term in text gets its meaning as a tooltip. */
const UNGLOSSED = new Set(['svg', 'code', 'pre', 'title', 'a', 'dt', 'details', 'style', 'script', 'textarea', 'h1', 'button'])

/** Mark glossary terms in the brief's text (escaped HTML) with their meaning as a title tooltip. Code, links and drawings stay as they are. */
export function glossHtml(html: string, terms: Term[]): string {
  if (!terms.length) return html
  const escaped = terms.map(t => ({ term: esc(t.term), meaning: t.meaning }))
  const open: string[] = []
  return html.replace(/<(\/?)([a-zA-Z][\w-]*)[^>]*>|[^<]+/g, (token, closing: string | undefined, tag: string | undefined) => {
    if (tag) {
      const name = tag.toLowerCase()
      if (closing) {
        if (open.at(-1) === name) open.pop()
      } else if (UNGLOSSED.has(name) && !token.endsWith('/>')) open.push(name)
      return token
    }
    if (open.length) return token
    return splitTerms(token, escaped)
      .map(p => (typeof p === 'string' ? p : `<span class="term" title="${esc(p.term.meaning)}">${p.text}</span>`))
      .join('')
  })
}

/** A sequence diagram: one lifeline per part, one numbered arrow per step, labels linking to the code. */
export function sequenceSvg(seq: SequenceView): string {
  const l = layoutSequence(seq.steps)
  const heads = l.actors
    .map(a => `<g class="actor"><rect x="${a.box.x}" y="${a.box.y}" width="${a.box.w}" height="${a.box.h}" rx="8"/><text x="${a.x}" y="29" text-anchor="middle">${esc(a.label)}<title>${esc(a.name)}</title></text></g><line class="lifeline" x1="${a.x}" y1="${l.lifeline.top}" x2="${a.x}" y2="${l.lifeline.bottom}"/>`)
    .join('')
  const steps = l.steps
    .map((st, i) => {
      const code = seq.steps[i]!.code
      const text = `<text class="step-label" x="${st.textX}" y="${st.y - 6}" text-anchor="middle">${esc(st.text)}<title>${esc(`${st.n}. ${st.label}${st.path ? ` (${st.path}${st.line ? `:${st.line}` : ''})` : ''}`)}</title></text>`
      const linked = code?.href?.startsWith('https://') ? `<a href="${esc(code.href)}">${text}</a>` : text
      const arrow = st.self ? `<path class="step" d="M${st.x1} ${st.y} h30 v14 h-26" marker-end="url(#seq-arrow)"/>` : `<line class="step" x1="${st.x1}" y1="${st.y}" x2="${st.x2 + (st.x2 > st.x1 ? -4 : 4)}" y2="${st.y}" marker-end="url(#seq-arrow)"/>`
      return `${arrow}${linked}`
    })
    .join('')
  return `<svg class="sequence" viewBox="0 0 ${l.width} ${l.height}" role="img" aria-label="${esc(seq.title)}: ${seq.steps.length} steps"><defs><marker id="seq-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" class="arrowhead"/></marker></defs>${heads}${steps}</svg>`
}

function sequences(key: AnswerKey): string {
  if (!key.sequences.length) return ''
  return key.sequences
    .map(seq => `<div class="walk"><h3>${esc(seq.title)}</h3>${seq.trigger ? `<p class="muted">Starts when ${esc(seq.trigger)}</p>` : ''}${sequenceSvg(seq)}
<ol class="steps">${seq.steps
      .map(
        st => `<li><strong>${esc(st.from)}</strong> → <strong>${esc(st.to)}</strong>: ${esc(st.label)}${
          st.code ? ` <a class="cite" href="${esc(st.code.href ?? '#')}" rel="noreferrer noopener">${esc(st.code.label)}</a><code class="line">${esc(st.code.quote ?? st.code.title)}</code>` : st.path ? ` <span class="cite inferred" title="The line was not found in the code at the change's last commit">${esc(st.path)}: line not found</span>` : ''
        }</li>`
      )
      .join('')}</ol>${cites(seq.evidence, false)}${seq.question || seq.latest ? yours({ title: seq.title, fields: {}, body: '', evidence: [], inferred: false, prompt: seq.question, latest: seq.latest }) : ''}</div>`)
    .join('')
}

/** A lifecycle as a state diagram: rounded states, the initial dot, final states double-bordered, labelled transitions. */
export function stateSvg(l: LifecycleView): string {
  const g = layoutStates(l)
  const { w: W, h: H } = g.box
  const marker = '<defs><marker id="state-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" class="arrowhead"/></marker></defs>'
  const start = g.start ? `<circle class="state-start" cx="${g.start.x}" cy="${g.start.y}" r="7"/><path class="transition" d="${g.start.path}" marker-end="url(#state-arrow)"/>` : ''
  const states = g.nodes
    .map(n => `<g class="state${n.final ? ' final' : ''}"><title>${esc(n.name)}${n.initial ? ' (starts here)' : ''}${n.final ? ' (ends here)' : ''}</title><rect x="${n.x}" y="${n.y}" width="${W}" height="${H}" rx="${H / 2}"/>${n.final ? `<rect class="inner" x="${n.x + 4}" y="${n.y + 4}" width="${W - 8}" height="${H - 8}" rx="${H / 2 - 4}"/>` : ''}<text x="${n.x + W / 2}" y="${n.y + H / 2 + 4}" text-anchor="middle">${esc(n.label)}</text></g>`)
    .join('')
  const edges = g.edges.map(e => `<path class="transition" d="${e.d}" marker-end="url(#state-arrow)"/>`).join('')
  const labels = g.edges
    .map((e, i) => {
      const code = l.transitions[i]?.code
      const text = `<text class="transition-label" x="${e.label.x}" y="${e.label.y}" text-anchor="middle">${esc(e.text)}<title>${esc(`${e.from} → ${e.to}: ${e.trigger}${e.guard ? ` [if ${e.guard}]` : ''}`)}</title></text>`
      return code?.href?.startsWith('https://') ? `<a href="${esc(code.href)}">${text}</a>` : text
    })
    .join('')
  return `<svg class="states" viewBox="0 0 ${g.width} ${g.height}" role="img" aria-label="${esc(l.title)}: ${l.states.length} states and ${l.transitions.length} transitions">${marker}${start}${edges}${states}${labels}</svg>`
}

function lifecycles(key: AnswerKey): string {
  return key.lifecycles
    .map(l => `<div class="walk"><h3>${esc(l.title)}</h3>${l.initial || l.finals.length ? `<p class="muted">${l.initial ? `Starts in ${esc(l.initial)}` : ''}${l.initial && l.finals.length ? '; ' : ''}${l.finals.length ? `ends in ${esc(l.finals.join(', '))}` : ''}</p>` : ''}${stateSvg(l)}
<ol class="steps">${l.transitions
      .map(
        t => `<li><strong>${esc(t.from)}</strong> → <strong>${esc(t.to)}</strong>: ${esc(t.trigger)}${t.guard ? ` <span class="muted">if ${esc(t.guard)}</span>` : ''}${
          t.code ? ` <a class="cite" href="${esc(t.code.href ?? '#')}" rel="noreferrer noopener">${esc(t.code.label)}</a><code class="line">${esc(t.code.quote ?? t.code.title)}</code>` : t.path ? ` <span class="cite inferred" title="The line was not found in the code at the change's last commit">${esc(t.path)}: line not found</span>` : ''
        }</li>`
      )
      .join('')}</ol>${cites(l.evidence, l.evidence.length === 0 && !l.transitions.some(t => t.code))}${l.question || l.latest ? yours({ title: l.title, fields: {}, body: '', evidence: [], inferred: false, prompt: l.question, latest: l.latest }) : ''}</div>`)
    .join('')
}

/** The data model: each structure a box listing its fields, relations as lines with how many on each end. */
export function dataModelSvg(entities: EntityInput[]): string {
  const g = layoutEntities(entities)
  const boxes = g.entities
    .map(e => {
      const rows = e.rows.length
        ? e.rows.map((f, i) => `<text class="field" x="${e.x + 12}" y="${e.y + 50 + i * 20}">${esc(f.name)}<tspan class="field-type"> ${esc(f.type)}</tspan>${f.note ? `<tspan class="field-note"> ${esc(f.note)}</tspan>` : ''}</text>`).join('') + (e.more ? `<text class="field-note" x="${e.x + 12}" y="${e.y + 50 + e.rows.length * 20}">… ${e.more} more</text>` : '')
        : e.note ? `<text class="field-note" x="${e.x + 12}" y="${e.y + 50}">${esc(e.note)}</text>` : ''
      return `<g class="entity"><title>${esc(entities.find(x => x.id === e.id)?.name ?? e.name)}</title><rect x="${e.x}" y="${e.y}" width="${e.w}" height="${e.h}" rx="8"/><line x1="${e.x}" y1="${e.y + 32}" x2="${e.x + e.w}" y2="${e.y + 32}"/><text class="entity-name" x="${e.x + 12}" y="${e.y + 21}">${esc(e.name)}</text>${rows}</g>`
    })
    .join('')
  const lines = g.edges
    .map(r => `<path class="relation" d="${r.path}"/>${r.ends.map(x => `<text class="cardinality" x="${x.x}" y="${x.y}" text-anchor="${x.anchor}">${esc(x.text)}</text>`).join('')}${r.label ? `<text class="relation-label" x="${r.label.x}" y="${r.label.y}" text-anchor="middle">${esc(r.label.text)}</text>` : ''}`)
    .join('')
  return `<svg class="data-model" viewBox="0 0 ${g.width} ${g.height}" role="img" aria-label="Data model: ${entities.length} structures and ${g.edges.length} relations">${lines}${boxes}</svg>`
}

function decisionLog(key: AnswerKey): string {
  if (!key.requirements.length) return ''
  return `<h3 class="sub">What was asked for, and what answered it</h3><table class="log"><thead><tr><th></th><th>Asked for</th><th>Decisions that serve it</th></tr></thead><tbody>${key.requirements
    .map(q => `<tr><td><strong>${esc(q.id)}</strong><br><span class="muted">${esc(q.by)}</span></td><td>${esc(q.text)}${cites(q.evidence, q.evidence.length === 0)}</td><td>${q.decisions.length ? q.decisions.map(d => esc(d)).join('<br>') : '<span class="muted">none</span>'}</td></tr>`)
    .join('')}</tbody></table>${
    key.unasked.length ? `<div class="own-initiative"><strong>Decided on the agent's own initiative</strong> (nothing asked for this):<ul>${key.unasked.map(d => `<li>${esc(d)}</li>`).join('')}</ul></div>` : ''
  }<h3 class="sub">Each decision</h3>`
}

function sectionHead(s: AnswerSection, n: number, tracking = true): string {
  const standing = tracking ? `<span class="status ${s.status}">${s.available ? STATUS[s.status] : 'Not on the board'}</span>${s.asked ? `<span class="muted">${pct(s.score)} over ${s.asked} answer${s.asked === 1 ? '' : 's'}</span>` : ''}` : ''
  return `<header class="q-head"><span class="q-num">${n}</span><h2>${esc(s.ask)}</h2>${standing}</header>
<p class="rubric"><span>A confident answer names</span> ${esc(s.names)}. <span class="flag">Red flag:</span> ${esc(s.redFlag)}.</p>`
}

/** Where the change sits: the system around it, the changed containers marked. */
function context(key: AnswerKey): string {
  const c = key.context
  if (!c) return ''
  return `<div class="where"><h3 class="sub">Where it sits</h3>${contextSvg(c)}${c.summary ? `<p>${esc(c.summary)}</p>` : ''}${cites(c.evidence, c.evidence.length === 0)}${
    c.containers.some(k => k.changed) ? `<p class="muted">Highlighted: the containers this change touches (${c.containers.filter(k => k.changed).map(k => esc(k.name)).join(', ')}).</p>` : ''
  }</div>`
}

function howItWorks(s: AnswerSection, key: AnswerKey): string {
  const d = key.diagram
  if (!d) return `${context(key)}<p class="muted">The board has no diagram yet. Explain the change again to draw one.</p>${sequences(key)}${lifecycles(key)}`
  return `${context(key)}${key.context ? '<h3 class="sub">The change itself</h3>' : ''}${diagramSvg(d)}
<ol class="flows">${d.flows
    .map(f => {
      const name = (id: string) => esc(d.parts.find(p => p.id === id)?.name ?? '')
      return `<li><strong>${name(f.from)}</strong> → <strong>${name(f.to)}</strong>${f.label ? `: ${esc(f.label)}` : ''}${f.evidence.length ? cites(f.evidence, false) : ''}</li>`
    })
    .join('')}</ol>
${d.summary ? `<p>${esc(d.summary)}</p>` : ''}${cites(d.evidence, d.evidence.length === 0)}${s.items.map(yours).join('')}${sequences(key)}${lifecycles(key)}`
}

function decisions(s: AnswerSection): string {
  return `<div class="cards">${s.items
    .map(i => {
      const f = i.fields
      const options = (f.Options ?? f.Considered ?? '').split(';').map(x => x.trim()).filter(x => x && !/no alternatives recorded/i.test(x))
      const serves = i.fields.Serves ? `<p class="serves${/^nothing/i.test(i.fields.Serves) ? ' none' : ''}">${/^nothing/i.test(i.fields.Serves) ? 'Serves nothing that was asked for' : `Serves ${esc(i.fields.Serves)}`}</p>` : ''
      const owner =
        i.owner === 'agent'
          ? '<p class="owner agent">Red flag: the agent picked it. No person gave this reason; make it yours or revisit it.</p>'
          : i.owner === 'person'
            ? '<p class="owner person">Your reason</p>'
            : i.owner === 'reviewer'
              ? '<p class="owner person">A reviewer\'s reason</p>'
              : '<p class="owner unclear">Whose reason: not recorded</p>'
      return `<article class="card ${i.status ?? ''}"><h3>${esc(i.title)}</h3>
<dl><dt>Chose</dt><dd>${esc(f.Decided ?? '')}</dd>
<dt>Over</dt><dd>${options.length ? options.map(o => `<s>${esc(o)}</s>`).join('<br>') : '<span class="muted">no alternatives recorded</span>'}</dd>
<dt>Because</dt><dd>${esc(f['Why it won'] ?? f.Why ?? 'not recorded')}</dd>
<dt>Cost</dt><dd>${esc(f['Trade-offs'] ?? 'none recorded')}</dd></dl>
${serves}${owner}${quotes(i.evidence)}${cites(i.evidence, i.inferred)}${yours(i)}</article>`
    })
    .join('')}</div>`
}

const RATING_MARK = { good: '●', ok: '◐', poor: '○' } as const

/** One decision's options across and criteria down, the chosen column marked; a table, so it reads without a drawing. */
export function optionsTable(title: string, m: OptionsMatrix, redFlag: boolean): string {
  const head = m.options
    .map(o => `<th scope="col" class="${o.chosen ? 'chosen' : ''}">${esc(o.name)}${o.chosen ? '<span class="tag">chosen</span>' : ''}${o.inferred ? '<span class="cite inferred" title="No evidence backs this option">inferred</span>' : ''}</th>`)
    .join('')
  const rows = m.criteria
    .map(
      (c, r) =>
        `<tr><th scope="row">${esc(c)}</th>${m.options
          .map(o => {
            const cell = o.cells[r]
            const note = cell?.note ? `<span class="cell-note">${esc(cell.note)}</span>` : ''
            return `<td class="${[o.chosen ? 'chosen' : '', cell?.rating ?? 'none'].filter(Boolean).join(' ')}">${cell?.rating ? `${RATING_MARK[cell.rating]} ${cell.rating}` : '<span class="muted">not assessed</span>'}${note}</td>`
          })
          .join('')}</tr>`
    )
    .join('')
  return `<table class="options-matrix"><caption>${esc(title)}${redFlag ? ' <span class="flag">⚑ the agent picked it</span>' : ''}</caption><thead><tr><th scope="col">Weighed on</th>${head}</tr></thead><tbody>${rows}</tbody></table>`
}

/** The Decisions section's matrices: every decision whose card compares its options. */
function optionsTables(s: AnswerSection): string {
  const compared = s.items.flatMap(i => {
    const m = parseOptions(i.body)
    return m ? [optionsTable(i.title, m, i.owner === 'agent') + cites(i.evidence, i.inferred)] : []
  })
  return compared.length ? `<h3 class="sub">How the options compare</h3><div class="matrices">${compared.join('')}</div>` : ''
}

const KIND_NAME = { risk: 'Risk', loose_end: 'Loose end', follow_up: 'Follow-up' } as const
const riskKind = (i: AnswerItem): RiskKind => (i.role === 'loose_end' || i.role === 'follow_up' ? i.role : 'risk')
const riskTitle = (i: AnswerItem) => i.title.replace(/^(Risk|Loose end|Follow-up): /, '')
/** A risk card's text without the likelihood and impact lines the grid already shows. */
const riskText = (body: string) => body.split('\n').filter(l => !/^(Likelihood|Impact): (low|medium|high)\s*$/i.test(l)).join('\n')

/** Risks on a likelihood × impact grid, numbered as in the list under it. */
export function riskSvg(risks: AnswerItem[]): string {
  const l = layoutRiskMatrix(risks.map((r, i) => ({ id: String(i), title: riskTitle(r), kind: riskKind(r), ...riskLevels(r.body) })))
  if (!l.dots.length && !l.more.length) return ''
  const zones = l.cells.map(c => `<rect class="zone heat-${c.heat}" x="${c.x + 2}" y="${c.y + 2}" width="${c.w - 4}" height="${c.h - 4}" rx="8"/>`).join('')
  const ticks = [...l.xTicks.map(t => `<text class="tick" x="${t.x}" y="${t.y}" text-anchor="middle">${t.label}</text>`), ...l.yTicks.map(t => `<text class="tick" x="${t.x}" y="${t.y}" text-anchor="end">${t.label}</text>`)].join('')
  const dots = l.dots
    .map(d => {
      const mark = d.kind === 'follow_up' ? `<rect x="${d.x - 9}" y="${d.y - 9}" width="18" height="18" rx="3"/>` : `<circle cx="${d.x}" cy="${d.y}" r="9"/>`
      return `<g class="risk-dot ${d.kind}"><title>${d.n}. ${KIND_NAME[d.kind]}: ${esc(d.title)}</title>${mark}<text class="dot-n" x="${d.x}" y="${d.y + 4}" text-anchor="middle">${d.n}</text><text class="dot-label" x="${d.x + 16}" y="${d.y + 4}">${esc(d.label)}</text></g>`
    })
    .join('')
  const more = l.more.map(m => `<text class="more" x="${m.x}" y="${m.y}">${esc(m.text)}</text>`).join('')
  return `<svg class="risk-grid" viewBox="0 0 ${l.width} ${l.height}" role="img" aria-label="${l.dots.length} of ${risks.length} risks placed by likelihood and impact">${zones}${ticks}<text class="axis" x="${l.xTitle.x}" y="${l.xTitle.y}" text-anchor="middle">Likelihood →</text><text class="axis" x="${l.yTitle.x}" y="${l.yTitle.y}">↑ Impact</text>${dots}${more}</svg>`
}

function risks(key: AnswerKey): string {
  if (!key.risks.length) return ''
  const items = key.risks
    .map(r => {
      const { likelihood, impact } = riskLevels(r.body)
      const rated = likelihood || impact ? ` <span class="muted">likelihood ${likelihood ?? 'not rated'} · impact ${impact ?? 'not rated'}</span>` : ''
      return `<li class="${riskKind(r)}"><span class="kind">${KIND_NAME[riskKind(r)]}</span> <strong>${esc(riskTitle(r))}</strong>${rated} ${esc(riskText(r.body))}${cites(r.evidence, r.inferred)}</li>`
    })
    .join('')
  return `<section id="risks"><h2>Risks and loose ends</h2>${riskSvg(key.risks)}<ol class="risks">${items}</ol></section>`
}

function table(items: AnswerItem[], columns: Array<[string, (i: AnswerItem) => string, string?]>, rowId?: (n: number) => string): string {
  return `<table><thead><tr>${columns.map(([h]) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${items
    .map((i, n) => `<tr class="${i.status ?? ''}"${rowId ? ` id="${esc(rowId(n))}"` : ''}>${columns.map(([, get, cls]) => `<td class="${cls ?? ''}">${get(i)}</td>`).join('')}</tr>
<tr class="detail"><td colspan="${columns.length}">${cites(i.evidence, i.inferred)}${yours(i)}</td></tr>`)
    .join('')}</tbody></table>`
}

function section(s: AnswerSection, n: number, key: AnswerKey): string {
  let body = ''
  const f = (name: string, alt?: string) => (i: AnswerItem) => esc(i.fields[name] ?? (alt ? i.fields[alt] : '') ?? '') || '<span class="muted">not recorded</span>'
  if (!s.items.length && s.kind !== 'how_it_works') body = '<p class="muted">Nothing on the board answers this yet. Explain the change again, or add the evidence (sessions, transcripts) that holds the answer.</p>'
  else if (s.kind === 'how_it_works') body = howItWorks(s, key)
  else if (s.kind === 'why_not') body = optionsTables(s) + decisionLog(key) + decisions(s)
  else if (s.kind === 'hostile') {
    // The picture first; when it has one input per row, each input links to its row.
    const t = key.threat
    const linked = t && t.inputs.length === s.items.length
    body = (t ? `${threatSvg(t, linked ? n => `#threat-${n}` : undefined)}<p class="muted">Dashed: the parts you trust. Each arrow is an untrusted input crossing in, labelled with the check that stops it; red ones have no check or a known gap.</p>` : '') + table(s.items, [
      ['If this is hostile', i => esc(i.title.replace(/^If\s+/i, '').replace(/\s+is hostile$/i, ''))],
      ['It can reach', f('Can reach')],
      ['Stopped by', f('Stopped by')],
      ['Gap', i => (i.fields.Gap ? `<span class="gap">${esc(i.fields.Gap)}</span>` : '<span class="muted">none found</span>')]
    ], linked ? n => `threat-${n}` : undefined)
  }
  else if (s.kind === 'data_structure')
    body = (key.dataModel ? dataModelSvg(key.dataModel) : '') + table(s.items, [
      ['Holds', i => `<strong>${esc(i.title)}</strong>`],
      ['Shape', f('Shape')],
      ['Read and written', f('Read and written')],
      ['As load grows', f('As load grows')],
      ['Why', f('Why')]
    ])
  else if (s.kind === 'where_fails') {
    const failures = s.items.filter(i => 'Fails when' in i.fields)
    const invariants = s.items.filter(i => 'Relies on' in i.fields)
    body = `${failures.length ? table(failures, [['Fails when', f('Fails when')], ['The user sees', f('User sees')], ['The signal', f('Signal')]]) : ''}${
      invariants.length ? `<h3 class="sub">What it relies on</h3>${table(invariants, [['Invariant', i => `<strong>${esc(i.title)}</strong>`], ['Relies on', f('Relies on')], ['Breaks if', f('Breaks if')]])}` : ''
    }`
  }
  return `<section class="question" id="${s.kind}">${sectionHead(s, n, key.tracking)}${body}</section>`
}

// --- charts --------------------------------------------------------------------------------------

function bars(rows: Array<{ label: string; value: number; note?: string; parts?: Array<{ value: number; cls: string }> }>, unit: string): string {
  if (!rows.length) return ''
  const max = Math.max(...rows.map(r => r.value), 1)
  const W = 420
  return `<svg class="bars" viewBox="0 0 760 ${rows.length * 30 + 10}" role="img" aria-label="${esc(unit)} by area">${rows
    .map((r, i) => {
      const y = 8 + i * 30
      let x = 220
      const segs = (r.parts ?? [{ value: r.value, cls: 'bar' }])
        .map(p => {
          const w = Math.max(2, (p.value / max) * W)
          const rect = `<rect class="${p.cls}" x="${x}" y="${y}" width="${w}" height="18" rx="3"/>`
          x += w
          return rect
        })
        .join('')
      return `<text class="bar-label" x="210" y="${y + 13}" text-anchor="end">${esc(r.label.length > 30 ? `${r.label.slice(0, 29)}…` : r.label)}</text>${segs}<text class="bar-value" x="${x + 8}" y="${y + 13}">${esc(r.note ?? String(r.value))}</text>`
    })
    .join('')}</svg>`
}

function impact(key: AnswerKey): string {
  const scanned = key.impact.filter(i => i.title.startsWith('Depends on it: '))
  const notes = key.impact.filter(i => !i.title.startsWith('Depends on it: '))
  if (!scanned.length && !notes.length) return ''
  const rows = scanned.map(i => {
    const n = Number(/^(\d+) place/.exec(i.body)?.[1] ?? 0)
    const viaImport = Number(/\((\d+) by importing/.exec(i.body)?.[1] ?? 0)
    return { label: i.title.replace(/^Depends on it: /, ''), value: n, note: `${n}${viaImport ? ` · ${viaImport} via imports` : ' · by name only'}`, parts: [{ value: viaImport, cls: 'bar strong' }, { value: n - viaImport, cls: 'bar' }] }
  })
  return `<section id="impact"><h2>System impact</h2><p class="muted">Code outside the change that depends on what it touched, found in the code at the change's last commit. Darker: real imports. Lighter: uses found by name only.</p>${bars(rows, 'Dependents')}${notes
    .map(i => `<div class="note"><strong>${esc(i.title)}</strong><p>${esc(i.body)}</p>${cites(i.evidence, i.inferred)}</div>`)
    .join('')}</section>`
}

function churn(key: AnswerKey): string {
  if (!key.churn.length) return ''
  return `<section id="churn"><h2>What changed where</h2>${bars(
    key.churn.map(c => ({ label: c.area, value: c.additions + c.deletions, note: `+${c.additions} −${c.deletions} · ${c.files} file${c.files === 1 ? '' : 's'}`, parts: [{ value: c.additions, cls: 'bar add' }, { value: c.deletions, cls: 'bar del' }] })),
    'Lines changed'
  )}</section>`
}

/** Before and after from the real diffs: old on the left, new on the right, changed lines marked. */
function beforeAfter(key: AnswerKey): string {
  if (!key.diffs.length) return ''
  const cell = (side: DiffRow['old'], cls: 'del' | 'add') =>
    side ? `<td class="ln">${side.n}</td><td class="code${side.changed ? ` ${cls}` : ''}">${esc(side.text) || ' '}</td>` : '<td class="ln"></td><td class="code none"></td>'
  const files = key.diffs.map(d => {
    const hunks = d.hunks
      .map(h => `<tr class="hunk"><td colspan="4">${esc(h.header)}</td></tr>${h.rows.map(r => `<tr>${cell(r.old, 'del')}${cell(r.new, 'add')}</tr>`).join('')}${h.cut ? '<tr class="hunk"><td colspan="4">… more in this hunk</td></tr>' : ''}`)
      .join('')
    const label = d.status === 'A' ? 'new file' : d.status === 'D' ? 'deleted' : d.status === 'R' ? 'renamed' : 'modified'
    return `<details class="diff"${d === key.diffs[0] ? ' open' : ''}><summary><code>${esc(d.path)}</code> <span class="muted">${label} · +${d.additions} −${d.deletions} · ${esc(d.commit)}</span></summary>
<div class="diff-scroll"><table class="split"><colgroup><col class="ln-col"><col><col class="ln-col"><col></colgroup><thead><tr><th colspan="2">Before</th><th colspan="2">After</th></tr></thead><tbody>${hunks}</tbody></table></div>${d.more ? `<p class="muted">${d.more} more hunk${d.more === 1 ? '' : 's'} in this file.</p>` : ''}${cites(d.evidence, false)}</details>`
  })
  return `<section id="diffs"><h2>Before and after</h2><p class="muted">The most-changed files, from the real diffs: be ready to say what each change does and why the old code wasn't enough.</p>${files.join('')}</section>`
}

function timeline(key: AnswerKey): string {
  if (!key.timeline.length) return ''
  return `<section id="timeline"><h2>How the work went</h2><ol class="timeline">${key.timeline
    .map(e => `<li><span class="when">${esc(e.label)}</span>${e.lines.map(l => `<span>${esc(l)}</span>`).join('')}</li>`)
    .join('')}</ol></section>`
}

function study(key: AnswerKey): string {
  const items = key.study.items
  if (!items.length) return ''
  return `<section id="study"><h2>Re-read before the review</h2><p class="muted">${key.study.studied} of ${items.length} read. From the areas your answers were weakest in.</p><ul class="checklist">${items
    .map(c => `<li class="${c.studied ? 'done' : ''}"><span class="box">${c.studied ? '✓' : ''}</span>${c.href?.startsWith('https://') ? `<a href="${esc(c.href)}" rel="noreferrer noopener">${esc(c.label)}</a>` : `<code title="${esc(c.open ?? '')}">${esc(c.label)}</code>`} ${esc(c.title)}</li>`)
    .join('')}</ul></section>`
}

function scorecard(key: AnswerKey): string {
  // Without readiness the hero only lists the five questions, as a way in to each section.
  if (!key.tracking) {
    return `<ol class="scorecard">${key.five
      .map((s, i) => `<li class="${s.available ? 'unasked' : 'na'}"><a href="#${s.kind}"><span class="q-num">${i + 1}</span><span class="ask">${esc(s.ask)}</span></a></li>`)
      .join('')}</ol>`
  }
  const defended = key.five.filter(s => s.status === 'defended').length
  const r = 54
  const c = 2 * Math.PI * r
  return `<div class="hero-score"><svg viewBox="0 0 140 140" class="ring" role="img" aria-label="Readiness ${key.readiness} percent"><circle cx="70" cy="70" r="${r}" class="ring-bg"/>${key.readiness > 0 ? `<circle cx="70" cy="70" r="${r}" class="ring-fg" stroke-dasharray="${(key.readiness / 100) * c} ${c}" transform="rotate(-90 70 70)"/>` : ''}<text x="70" y="70" text-anchor="middle" class="ring-value">${key.readiness}%</text><text x="70" y="92" text-anchor="middle" class="ring-label">ready</text></svg><p>${defended} of 5 defended</p></div>
<ol class="scorecard">${key.five
    .map((s, i) => `<li class="${s.available ? s.status : 'na'}"><a href="#${s.kind}"><span class="q-num">${i + 1}</span><span class="ask">${esc(s.ask)}</span><span class="status ${s.status}">${s.available ? STATUS[s.status] : 'Not on the board'}</span></a></li>`)
    .join('')}</ol>`
}

/**
 * The key a brief is drawn from. Without readiness it is a plain explainer: no answers, no grades,
 * no re-read list or test history (the board's answers stay, they are the explanation).
 */
function shown(key: AnswerKey): AnswerKey {
  if (key.tracking) return key
  const plain = (i: AnswerItem): AnswerItem => ({ ...i, latest: undefined, prompt: undefined, status: undefined })
  return {
    ...key,
    five: key.five.map(s => ({ ...s, items: s.items.map(plain) })),
    sequences: key.sequences.map(q => ({ ...q, question: undefined, latest: undefined })),
    lifecycles: key.lifecycles.map(q => ({ ...q, question: undefined, latest: undefined })),
    impact: key.impact.map(plain),
    risks: key.risks.map(plain),
    plan: key.plan.map(plain),
    study: { items: [], studied: 0 },
    drills: []
  }
}

export function toBriefHtml(input: AnswerKey): string {
  const key = shown(input)
  const scope = [
    key.change.scope.prs?.length ? `PRs ${key.change.scope.prs.map(n => `#${n}`).join(' ')}` : '',
    key.change.scope.branch ? `branch ${key.change.scope.branch.name}` : '',
    key.change.scope.commits?.range ? `commits ${key.change.scope.commits.range}` : '',
    key.change.scope.since || key.change.scope.until ? `${key.change.scope.since ?? '…'} → ${key.change.scope.until ?? 'now'}` : '',
    key.change.scope.repo ? key.change.scope.repo.split('/').slice(-1)[0]! : ''
  ].filter(Boolean)
  const rest = [
    impact(key),
    churn(key),
    beforeAfter(key),
    risks(key),
    key.plan.length
      ? `<section id="plan"><h2>Plan vs. actual</h2><div class="cards">${key.plan.map(p => `<article class="card"><h3>${esc(p.title)}</h3><p class="pre">${esc(p.body)}</p>${cites(p.evidence, p.inferred)}</article>`).join('')}</div></section>`
      : '',
    timeline(key),
    study(key)
  ].join('\n')
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<base target="_blank">
<title>Defense brief: ${esc(key.change.name)}</title>
<style>${CSS}</style>
</head>
<body>
<main>
${glossHtml(`<header class="hero">
<div><p class="eyebrow">Defense brief</p><h1>${esc(key.change.name)}</h1><p class="chips">${scope.map(s => `<span class="chip">${esc(s)}</span>`).join('')}<span class="chip">${esc(day(Date.now()))}</span></p>
${key.summary.text ? `<p class="lead">${esc(key.summary.text)}</p>${cites(key.summary.evidence, key.summary.evidence.length === 0)}` : ''}</div>
${scorecard(key)}
</header>
<p class="bar-note">The whiteboard test: anyone can pull you aside and ask you to explain this. What counts is the reasons: the shape on one diagram, each decision and why it won, the trust boundaries, the failure modes and how you would notice them. Not recall.</p>
${glossary(key.glossary)}
${key.five.map((s, i) => section(s, i + 1, key)).join('\n')}
${rest}`, key.glossary?.terms ?? [])}
<footer><p class="muted">${key.tracking ? `${key.drills.length} test${key.drills.length === 1 ? '' : 's'}${key.drills.length ? `, latest ${day(key.drills[0]!.startedAt)}` : ''}. ` : ''}Every claim links to its evidence; anything with none says “inferred”. Made by Cognitive Defense Board.</p></footer>
</main>
</body>
</html>
`
}

const cellText = (text: string) => text.replace(/\|/g, '\\|').replace(/\n/g, ' ')

/** A decision's matrix as a Markdown table: criteria down, options across, the chosen one in bold. */
export function optionsMarkdown(m: OptionsMatrix): string[] {
  return [
    `| Weighed on | ${m.options.map(o => (o.chosen ? `**${cellText(o.name)}** (chosen)` : cellText(o.name)) + (o.inferred ? ' _(inferred)_' : '')).join(' | ')} |`,
    `|---|${m.options.map(() => '---').join('|')}|`,
    ...m.criteria.map((c, r) => `| ${cellText(c)} | ${m.options.map(o => {
      const cell = o.cells[r]
      return cell?.rating ? `${cell.rating}${cell.note ? `: ${cellText(cell.note)}` : ''}` : '_not assessed_'
    }).join(' | ')} |`)
  ]
}

/** The risk grid as a Markdown table: impact down (high first), likelihood across, each cell its risks' numbers. */
export function riskMarkdown(risks: AnswerItem[]): string[] {
  const rated = risks.map((r, n) => ({ n: n + 1, ...riskLevels(r.body) }))
  if (!rated.some(r => r.likelihood && r.impact)) return []
  const levels = ['low', 'medium', 'high'] as const
  const cell = (l: string, i: string) => rated.filter(r => r.likelihood === l && r.impact === i).map(r => `#${r.n}`).join(', ')
  return [
    '| Impact ↓ / Likelihood → | low | medium | high |',
    '|---|---|---|---|',
    ...[...levels].reverse().map(i => `| **${i}** | ${levels.map(l => cell(l, i) || ' ').join(' | ')} |`),
    ''
  ]
}

/** The same brief as Markdown, answers included, for pasting into a doc or a PR. */
export function toBriefMarkdown(input: AnswerKey): string {
  const key = shown(input)
  const link = (c: Cited) => (c.href?.startsWith('https://') ? `[${c.label}](${c.href})` : `\`${c.label}\``)
  const cl = (list: Cited[], inferred: boolean) => (inferred ? ' _(inferred)_' : list.length ? ` (${list.slice(0, 3).map(link).join(', ')})` : '')
  const your = (i: AnswerItem) =>
    i.latest ? `\n  - _Your answer (${STATUS[i.latest.grade.verdict]}, ${pct(i.latest.grade.score)}):_ ${i.latest.answer.replace(/\n/g, ' ')}${i.latest.grade.missed.length ? `\n  - _Missed:_ ${i.latest.grade.missed.join('; ')}` : ''}` : ''
  const out = [`# Defense brief: ${key.change.name}`, '', ...(key.tracking ? [`**Readiness ${key.readiness}%** · ${key.five.filter(s => s.status === 'defended').length} of 5 defended`, ''] : []), key.summary.text + cl(key.summary.evidence, !key.summary.evidence.length), '']
  if (key.glossary?.terms.length) out.push('## Glossary', '', ...key.glossary.terms.map(t => `- **${t.term}**: ${t.meaning}`), '')
  if (key.tracking) out.push('| Question | Status |', '|---|---|', ...key.five.map(s => `| ${s.ask} | ${s.available ? STATUS[s.status] : 'Not on the board'} |`), '')
  key.five.forEach((s, n) => {
    out.push(`## ${n + 1}. ${s.ask}`, '', `_A confident answer names ${s.names}. Red flag: ${s.redFlag}._`, '')
    if (s.kind === 'why_not' && key.requirements.length) {
      out.push('**What was asked for, and what answered it**', '', ...key.requirements.map(q => `- **${q.id}** (${q.by}): ${q.text} → ${q.decisions.length ? q.decisions.join('; ') : '_nothing_'}`), '')
      if (key.unasked.length) out.push(`**Decided on the agent's own initiative:** ${key.unasked.join('; ')}`, '')
    }
    if (s.kind === 'how_it_works' && key.context) {
      const c = key.context
      out.push(
        `**Where it sits:** ${c.system.name}${c.system.does ? `, ${c.system.does}` : ''}${cl(c.evidence, !c.evidence.length)}`,
        '',
        ...c.people.map(p => `- Person **${p.name}**: ${p.does}${p.to ? ` → ${p.to}` : ''}`),
        ...c.containers.map(k => `- Container **${k.name}**${k.changed ? ' _(changed here)_' : ''}: ${k.does}`),
        ...c.externals.map(e => `- Neighbour **${e.name}**: ${e.does}${e.to ? ` ← ${e.to}` : ''}`),
        '',
        c.summary,
        ''
      )
    }
    if (s.kind === 'hostile' && key.threat) {
      out.push('**Inputs crossing a trust boundary**', '', ...key.threat.inputs.map(t => `- ${t.actor} → ${t.zone}: ${t.crosses}. Stopped by: ${noCheck(t.check) ? '**no check**' : t.check}${t.gap ? `. **Gap:** ${t.gap}` : ''}`), '')
    }
    if (s.kind === 'how_it_works' && key.sequences.length) {
      for (const seq of key.sequences) {
        out.push(`**${seq.title}**${seq.trigger ? ` (starts when ${seq.trigger})` : ''}`, '', ...seq.steps.map(st => `${st.n}. ${st.from} → ${st.to}: ${st.label}${st.code ? ` (${link(st.code)})` : ''}`), '')
      }
    }
    if (s.kind === 'how_it_works') {
      for (const l of key.lifecycles) {
        const ends = [l.initial ? `starts in ${l.initial}` : '', l.finals.length ? `ends in ${l.finals.join(', ')}` : ''].filter(Boolean).join('; ')
        out.push(`**Lifecycle: ${l.title}**${ends ? ` (${ends})` : ''}`, '', ...l.transitions.map(t => `- ${t.from} → ${t.to}: ${t.trigger}${t.guard ? ` (if ${t.guard})` : ''}${t.code ? ` (${link(t.code)})` : ''}`), '')
      }
    }
    if (s.kind === 'how_it_works' && key.diagram) {
      const name = (id: string) => key.diagram!.parts.find(p => p.id === id)?.name ?? id
      out.push(...key.diagram.parts.map(p => `- **${p.name}**: ${p.does}`), '', ...key.diagram.flows.map((f, i) => `${i + 1}. ${name(f.from)} → ${name(f.to)}${f.label ? `: ${f.label}` : ''}${cl(f.evidence, false)}`), '', key.diagram.summary, '')
      out.push(...s.items.map(your).filter(Boolean))
    } else {
      if (s.kind === 'why_not') {
        const compared = s.items.flatMap(i => {
          const m = parseOptions(i.body)
          return m ? [{ i, m }] : []
        })
        if (compared.length) out.push('**How the options compare**', '')
        for (const { i, m } of compared) out.push(`_${i.title}_${i.owner === 'agent' ? ' (red flag: the agent picked it)' : ''}`, '', ...optionsMarkdown(m), '')
      }
      for (const i of s.items) {
        const owner = i.owner === 'agent' ? ' **Red flag: the agent picked it.**' : ''
        // The matrix lines read as the table above, not as fields.
        out.push(`- **${i.title}**${owner}${cl(i.evidence, i.inferred)}`, ...Object.entries(i.fields).filter(([k, v]) => v && k !== 'Compared on').map(([k, v]) => `  - ${k}: ${v}`))
        if (s.kind === 'data_structure') {
          const m = key.dataModel?.find(e => e.name === i.title)
          if (m?.fields.length) out.push(`  - Fields: ${m.fields.map(f => `${f.name} (${f.type}${f.note ? `, ${f.note}` : ''})`).join('; ')}`)
          const ends = (c: string) => cardinalityEnds(c)?.join(' to ') ?? c
          if (m?.relations.length) out.push(`  - Relations: ${m.relations.map(r => `${ends(r.cardinality)} ${key.dataModel!.find(e => e.id === r.to)?.name ?? ''}${r.label ? ` (${r.label})` : ''}`.trim()).join('; ')}`)
        }
        const said = i.evidence.filter(c => c.quote && c.speaker && c.speaker !== 'unknown').slice(0, 2)
        out.push(...said.map(c => `  - > ${c.speaker === 'you' ? 'You' : c.speaker === 'Claude' ? 'Claude' : 'A reviewer'}: ${c.quote}`))
        const y = your(i)
        if (y) out.push(y.slice(1))
      }
    }
    out.push('')
  })
  if (key.diffs.length) {
    out.push('## Before and after', '')
    for (const d of key.diffs) {
      const body = d.hunks.flatMap(h => [h.header, ...h.rows.flatMap(r => (r.old && r.new && !r.old.changed ? [` ${r.old.text}`] : [...(r.old ? [`-${r.old.text}`] : []), ...(r.new ? [`+${r.new.text}`] : [])]))])
      // A fence longer than any backtick run in the code, so the code can't close it.
      const fence = '`'.repeat(Math.max(3, ...body.map(l => Math.max(0, ...(l.match(/`+/g) ?? []).map(m => m.length + 1)))))
      out.push(`**${d.path}** (+${d.additions} −${d.deletions}, ${d.commit})${cl(d.evidence, false)}`, '', `${fence}diff`, ...body, fence, '')
    }
  }
  if (key.risks.length) {
    out.push('## Risks and loose ends', '', ...riskMarkdown(key.risks))
    out.push(...key.risks.map((r, n) => {
      const { likelihood, impact } = riskLevels(r.body)
      const rated = likelihood || impact ? ` _(likelihood ${likelihood ?? 'not rated'}, impact ${impact ?? 'not rated'})_` : ''
      return `${n + 1}. **${r.title}**${rated}: ${riskText(r.body).replace(/\n/g, ' ')}${cl(r.evidence, r.inferred)}`
    }), '')
  }
  if (key.study.items.length) out.push('## Re-read before the review', '', ...key.study.items.map(c => `- [${c.studied ? 'x' : ' '}] ${link(c)} ${c.title}`), '')
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n'
}

const CSS = `
:root { color-scheme: light dark; --ink: #1d1f24; --ink-2: #4a4f59; --ink-3: #7c828d; --paper: #f6f4ef; --surface: #fff; --surface-2: #f0eee9; --line: #dedad2; --accent: #2f5bd3; --ok: #2c7a4b; --warn: #a86b00; --bad: #b4362c; --add: #2c7a4b; --del: #b4362c; }
@media (prefers-color-scheme: dark) { :root { --ink: #ecebe7; --ink-2: #b9b8b2; --ink-3: #8a8983; --paper: #1b1c1f; --surface: #26272b; --surface-2: #2f3035; --line: #3d3e44; --accent: #7c9cf5; --ok: #7fd3a0; --warn: #f0c070; --bad: #f08a80; --add: #7fd3a0; --del: #f08a80; } }
* { box-sizing: border-box; }
body { margin: 0; padding: 40px 24px 80px; font: 15px/1.55 ui-sans-serif, system-ui, -apple-system, sans-serif; color: var(--ink); background: var(--paper); }
main { max-width: 1040px; margin: 0 auto; display: flex; flex-direction: column; gap: 28px; }
h1 { font-size: 32px; line-height: 1.15; margin: 4px 0 10px; }
h2 { font-size: 21px; margin: 0; }
h3 { font-size: 15px; margin: 0 0 8px; }
h3.sub { margin: 18px 0 8px; color: var(--ink-2); }
a { color: var(--accent); }
.muted { color: var(--ink-3); }
.eyebrow { margin: 0; font-size: 12px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: var(--accent); }
.hero { display: grid; grid-template-columns: 1fr 300px; gap: 28px; align-items: start; }
.lead { font-size: 16px; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; margin: 0; }
.chip { padding: 1px 10px; border: 1px solid var(--line); border-radius: 999px; font-size: 12px; color: var(--ink-2); background: var(--surface); }
.hero-score { display: flex; flex-direction: column; align-items: center; gap: 4px; }
.hero-score p { margin: 0; font-weight: 600; }
.ring { width: 150px; height: 150px; }
.ring-bg { fill: none; stroke: var(--surface-2); stroke-width: 14; }
.ring-fg { fill: none; stroke: var(--accent); stroke-width: 14; stroke-linecap: round; }
.ring-value { font-size: 30px; font-weight: 800; fill: var(--ink); }
.ring-label { font-size: 12px; fill: var(--ink-3); text-transform: uppercase; letter-spacing: .08em; }
.scorecard { grid-column: 1 / -1; display: grid; grid-template-columns: repeat(5, 1fr); gap: 10px; padding: 0; margin: 0; list-style: none; }
.scorecard a { display: flex; flex-direction: column; gap: 8px; height: 100%; padding: 14px; border-radius: 12px; background: var(--surface); border: 1px solid var(--line); border-top: 5px solid var(--line); color: inherit; text-decoration: none; }
.scorecard li.defended a { border-top-color: var(--ok); } .scorecard li.shaky a { border-top-color: var(--warn); } .scorecard li.cant_explain a { border-top-color: var(--bad); }
.scorecard li.na a { opacity: .55; }
.scorecard .ask { font-weight: 700; line-height: 1.25; flex: 1; }
.q-num { display: inline-grid; place-items: center; width: 26px; height: 26px; border-radius: 50%; background: var(--ink); color: var(--paper); font-size: 13px; font-weight: 700; flex: none; }
.status { font-size: 11px; font-weight: 700; letter-spacing: .05em; text-transform: uppercase; color: var(--ink-3); }
.status.defended { color: var(--ok); } .status.shaky { color: var(--warn); } .status.cant_explain { color: var(--bad); }
.bar-note { margin: 0; padding: 14px 18px; border-left: 4px solid var(--accent); background: var(--surface); border-radius: 0 10px 10px 0; color: var(--ink-2); }
section { display: flex; flex-direction: column; gap: 12px; padding: 22px; background: var(--surface); border: 1px solid var(--line); border-radius: 16px; }
.q-head { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.rubric { margin: 0; font-size: 14px; color: var(--ink-2); }
.rubric span:first-child { font-weight: 600; color: var(--ink); }
.flag { font-weight: 600; color: var(--bad); }
.diagram { width: 100%; height: auto; max-height: 560px; }
.node rect { fill: var(--surface-2); stroke: var(--line); stroke-width: 1.5; }
.node-name { font-weight: 700; font-size: 13px; fill: var(--ink); }
.node-does { font-size: 11.5px; fill: var(--ink-2); }
.edge { fill: none; stroke: var(--accent); stroke-width: 1.8; opacity: .8; }
.arrowhead { fill: var(--accent); }
.badge circle { fill: var(--accent); stroke: var(--surface); stroke-width: 2; }
.badge text { font-size: 11px; font-weight: 700; fill: var(--surface); }
.flows { margin: 0; padding-left: 22px; font-size: 14px; }
.walk { display: flex; flex-direction: column; gap: 8px; margin-top: 18px; padding-top: 16px; border-top: 1px dashed var(--line); }
.sequence { width: 100%; height: auto; }
.actor rect { fill: var(--surface-2); stroke: var(--line); stroke-width: 1.5; }
.actor text { font-size: 12px; font-weight: 700; fill: var(--ink); }
.lifeline { stroke: var(--line); stroke-width: 1.5; stroke-dasharray: 4 4; }
.states, .data-model { width: 100%; height: auto; max-height: 620px; }
.state rect { fill: var(--surface-2); stroke: var(--accent); stroke-width: 1.5; }
.state.final rect.inner { fill: none; stroke-width: 1.2; }
.state text { font-size: 12.5px; font-weight: 700; fill: var(--ink); }
.state-start { fill: var(--ink); }
.transition { fill: none; stroke: var(--accent); stroke-width: 1.6; }
.transition-label, .relation-label, .cardinality { font-size: 11.5px; fill: var(--ink-2); paint-order: stroke; stroke: var(--paper); stroke-width: 4px; }
a .transition-label { fill: var(--accent); text-decoration: underline; }
.cardinality { font-weight: 700; fill: var(--accent); }
.entity rect { fill: var(--surface); stroke: var(--line); stroke-width: 1.5; }
.entity line { stroke: var(--line); }
.entity-name { font-size: 13px; font-weight: 700; fill: var(--ink); }
.field { font: 12px ui-monospace, monospace; fill: var(--ink); }
.field-type { fill: var(--ink-2); }
.field-note { font: italic 11.5px ui-sans-serif, system-ui, sans-serif; fill: var(--ink-3); }
.relation { fill: none; stroke: var(--ink-3); stroke-width: 1.6; }
.step { fill: none; stroke: var(--accent); stroke-width: 1.8; }
.step-label { font-size: 11.5px; fill: var(--ink-2); paint-order: stroke; stroke: var(--surface); stroke-width: 4px; }
a .step-label { fill: var(--accent); text-decoration: underline; }
.steps { margin: 0; padding-left: 22px; font-size: 14px; display: flex; flex-direction: column; gap: 6px; }
.steps .line { display: block; margin-top: 2px; padding: 2px 8px; font: 12px ui-monospace, monospace; color: var(--ink-2); background: var(--surface-2); border-radius: 6px; white-space: pre-wrap; overflow-wrap: anywhere; }
.log td { border-bottom: 1px solid var(--line); padding: 10px 8px; }
.own-initiative { margin-top: 12px; padding: 10px 14px; border-radius: 10px; background: color-mix(in srgb, var(--warn) 14%, transparent); }
.own-initiative ul { margin: 6px 0 0; padding-left: 20px; }
.serves { margin: 6px 0 0; font-size: 13px; color: var(--ink-2); }
.serves.none { color: var(--warn); font-weight: 600; }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 12px; }
.diff { border: 1px solid var(--line); border-radius: 12px; background: var(--paper); }
.diff > summary { padding: 10px 14px; cursor: pointer; display: flex; gap: 10px; flex-wrap: wrap; align-items: baseline; }
.diff > .cites, .diff > p { padding: 0 14px 10px; margin: 0; }
.diff-scroll { overflow-x: auto; border-top: 1px solid var(--line); }
.split { width: 100%; border-collapse: collapse; table-layout: fixed; font: 12px/1.5 ui-monospace, monospace; }
.split th { text-align: left; padding: 6px 10px; font: 600 11px system-ui, sans-serif; text-transform: uppercase; letter-spacing: .06em; color: var(--ink-3); background: var(--surface-2); }
.split .ln-col { width: 48px; }
.split .ln { padding: 0 8px; text-align: right; color: var(--ink-3); user-select: none; vertical-align: top; }
.split .code { padding: 0 10px; white-space: pre-wrap; overflow-wrap: anywhere; vertical-align: top; }
.split .code.del { background: color-mix(in srgb, var(--del) 14%, transparent); }
.split .code.add { background: color-mix(in srgb, var(--add) 14%, transparent); }
.split .code.none { background: var(--surface-2); }
.split .hunk td { padding: 4px 10px; color: var(--ink-3); background: color-mix(in srgb, var(--accent) 8%, transparent); }
.card { padding: 16px; border: 1px solid var(--line); border-radius: 12px; background: var(--paper); }
.card.defended { border-left: 4px solid var(--ok); } .card.shaky { border-left: 4px solid var(--warn); } .card.cant_explain { border-left: 4px solid var(--bad); }
dl { display: grid; grid-template-columns: 74px 1fr; gap: 6px 10px; margin: 0 0 10px; font-size: 14px; }
dt { font-weight: 700; color: var(--ink-3); font-size: 12px; text-transform: uppercase; letter-spacing: .04em; padding-top: 2px; }
dd { margin: 0; }
s { color: var(--ink-3); }
.owner { margin: 8px 0; padding: 6px 10px; border-radius: 8px; font-size: 13px; font-weight: 600; }
.owner.agent { background: color-mix(in srgb, var(--bad) 14%, transparent); color: var(--bad); }
.owner.person { background: color-mix(in srgb, var(--ok) 14%, transparent); color: var(--ok); }
.owner.unclear { background: var(--surface-2); color: var(--ink-3); }
.quotes { display: flex; flex-direction: column; gap: 6px; }
.quote { margin: 0; padding: 8px 12px; border-left: 3px solid var(--ink-3); background: var(--surface); border-radius: 0 8px 8px 0; font-size: 13px; color: var(--ink-2); }
.quote.you { border-left-color: var(--ok); } .quote.Claude { border-left-color: #8a5cf6; } .quote.reviewer { border-left-color: var(--accent); }
.who { display: block; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .05em; color: var(--ink-3); }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
th { text-align: left; font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: var(--ink-3); border-bottom: 2px solid var(--line); padding: 8px; }
td { padding: 10px 8px 4px; vertical-align: top; }
tr.detail td { padding: 0 8px 12px; border-bottom: 1px solid var(--line); }
.gap { color: var(--bad); font-weight: 600; }
.term { text-decoration: underline dotted; text-underline-offset: 3px; cursor: help; }
.glossary { display: grid; grid-template-columns: max-content 1fr; gap: 6px 16px; margin: 0; font-size: 14px; }
.glossary dt { font: 600 13px ui-monospace, monospace; color: var(--ink); text-transform: none; letter-spacing: 0; }
.where { display: flex; flex-direction: column; gap: 8px; }
.c4 .c4-system rect { fill: none; stroke: var(--ink-3); stroke-width: 1.5; stroke-dasharray: 6 5; }
.c4 .c4-person rect, .c4 .c4-external rect { fill: var(--surface-2); stroke: var(--line); stroke-width: 1.5; }
.c4 .c4-external rect { stroke-dasharray: 3 3; }
.c4 .c4-container rect { fill: var(--surface); stroke: var(--line); stroke-width: 1.5; }
.c4 .c4-container.changed rect { fill: color-mix(in srgb, var(--accent) 16%, var(--surface)); stroke: var(--accent); stroke-width: 2.5; }
.threat .zone rect { fill: color-mix(in srgb, var(--ok) 6%, transparent); stroke: var(--ok); stroke-width: 1.5; stroke-dasharray: 7 5; }
.threat .zone-name { font-weight: 700; font-size: 13px; fill: var(--ink); }
.threat .zone-tag { font-size: 11px; fill: var(--ok); text-transform: uppercase; letter-spacing: .06em; }
.threat .hostile rect { fill: color-mix(in srgb, var(--bad) 10%, var(--surface)); stroke: var(--bad); stroke-width: 1.5; }
.threat .input path { fill: none; stroke: var(--accent); stroke-width: 1.8; }
.threat .input circle { fill: var(--accent); }
.threat .input rect { fill: var(--surface-2); stroke: var(--line); stroke-width: 1.5; }
.threat .input .check { font-size: 11.5px; fill: var(--ink-2); paint-order: stroke; stroke: var(--surface); stroke-width: 4px; }
.threat .input.gap path { stroke: var(--bad); stroke-dasharray: 5 4; }
.threat .input.gap circle { fill: var(--bad); }
.threat .input.gap .check { fill: var(--bad); font-weight: 700; }
.threat #threat-arrow path { fill: var(--accent); } .threat #threat-arrow-gap path { fill: var(--bad); }
.threat a .input:hover rect { stroke: var(--accent); }
.cites { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0 0; }
.cite { padding: 0 8px; border: 1px solid var(--line); border-radius: 999px; font: 11.5px/1.6 ui-monospace, monospace; color: var(--accent); text-decoration: none; background: var(--surface); }
.cite.studied { border-color: var(--ok); color: var(--ok); }
.cite.inferred { border: 1px dashed var(--bad); color: var(--bad); }
.cite.more { color: var(--ink-3); }
.yours { margin-top: 10px; padding: 8px 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface-2); font-size: 14px; }
.yours summary { cursor: pointer; font-weight: 600; }
.yours.empty summary { color: var(--ink-3); font-weight: 500; }
.yours .answer { margin: 8px 0; padding: 8px 12px; border-left: 3px solid var(--ink-3); white-space: pre-wrap; }
.yours ul { margin: 4px 0 8px; padding-left: 20px; }
.yours .flag strong { color: var(--bad); }
.bars { width: 100%; height: auto; }
.bar { fill: color-mix(in srgb, var(--accent) 45%, transparent); } .bar.strong { fill: var(--accent); } .bar.add { fill: var(--add); } .bar.del { fill: var(--del); }
.bar-label { font-size: 12px; fill: var(--ink-2); } .bar-value { font-size: 11.5px; fill: var(--ink-3); }
.note { padding: 10px 14px; border-radius: 10px; background: var(--paper); }
.note p { margin: 4px 0 0; }
.risks { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 8px; }
.risks .kind { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; color: var(--bad); }
.risks .loose_end .kind { color: var(--warn); }
.risks .follow_up .kind { color: var(--accent); }
.risk-grid { width: 100%; height: auto; max-height: 520px; }
.risk-grid .zone { fill: var(--surface-2); stroke: var(--line); }
.risk-grid .zone.heat-2 { fill: color-mix(in srgb, var(--warn) 12%, var(--surface)); }
.risk-grid .zone.heat-3 { fill: color-mix(in srgb, var(--bad) 12%, var(--surface)); }
.risk-grid .zone.heat-4 { fill: color-mix(in srgb, var(--bad) 22%, var(--surface)); }
.risk-grid .tick { font-size: 12px; fill: var(--ink-2); }
.risk-grid .axis { font-size: 12px; font-weight: 700; fill: var(--ink-2); }
.risk-grid .risk-dot circle, .risk-grid .risk-dot rect { fill: var(--bad); stroke: var(--surface); stroke-width: 2; }
.risk-grid .risk-dot.loose_end circle { fill: var(--surface); stroke: var(--warn); stroke-width: 2.5; }
.risk-grid .risk-dot.follow_up rect { fill: var(--surface); stroke: var(--accent); stroke-width: 2.5; }
.risk-grid .dot-n { font-size: 10px; font-weight: 700; fill: #fff; }
.risk-grid .risk-dot.loose_end .dot-n, .risk-grid .risk-dot.follow_up .dot-n { fill: var(--ink); }
.risk-grid .dot-label { font-size: 12px; fill: var(--ink); }
.risk-grid .more { font-size: 11px; font-style: italic; fill: var(--ink-3); }
.matrices { display: flex; flex-direction: column; gap: 18px; }
.options-matrix caption { text-align: left; font-weight: 700; padding: 0 0 6px; }
.options-matrix caption .flag { color: var(--bad); font-size: 13px; }
.options-matrix th.chosen { color: var(--accent); }
.options-matrix .tag { margin-left: 6px; padding: 0 6px; border-radius: 999px; font-size: 10px; background: var(--accent); color: #fff; }
.options-matrix td.chosen, .options-matrix th.chosen { background: color-mix(in srgb, var(--accent) 7%, transparent); }
.options-matrix td.good { color: var(--ok); }
.options-matrix td.ok { color: var(--warn); }
.options-matrix td.poor { color: var(--bad); }
.options-matrix .cell-note { display: block; font-size: 12.5px; color: var(--ink-2); }
.options-matrix .cite { margin-left: 6px; }
.timeline { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 10px; }
.timeline li { display: flex; flex-direction: column; gap: 4px; padding: 12px; border-top: 4px solid var(--accent); background: var(--paper); border-radius: 0 0 10px 10px; font-size: 13px; }
.when { font-weight: 700; }
.checklist { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; font-size: 14px; }
.checklist .box { display: inline-grid; place-items: center; width: 18px; height: 18px; margin-right: 8px; border: 1.5px solid var(--ink-3); border-radius: 5px; font-size: 12px; vertical-align: -3px; }
.checklist li.done .box { border-color: var(--ok); color: var(--ok); }
.pre { white-space: pre-wrap; }
footer { text-align: center; font-size: 13px; }
@media (max-width: 760px) { .hero { grid-template-columns: 1fr; } .scorecard { grid-template-columns: 1fr 1fr; } }
@media print { body { background: #fff; padding: 0; } section { break-inside: avoid; border-color: #ccc; } .yours { display: block; } details > summary { list-style: none; } details:not([open]) > *:not(summary) { display: block; } }
`
