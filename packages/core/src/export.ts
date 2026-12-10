import { cite, githubRepoFrom, type Citation } from './evidence/provenance.ts'
import type { EvidenceRecord } from './evidence/types.ts'
import type { Board, Item } from './types.ts'

/**
 * A board as Markdown, CSV or a self-contained HTML page. Sections in reading order, notes and
 * action items with owners and due dates, delivered results, and every card's evidence as a
 * citation (or "inferred" when it has none).
 */

type Section = { id: string | null; title: string; step?: number; items: Item[] }

const textOf = (item: Item): string => ('text' in item ? item.text : 'title' in item ? item.title : '')
const reading = (a: Item, b: Item) => ('y' in a && 'y' in b ? a.y - b.y || a.x - b.x : 0)

function sections(board: Board): Section[] {
  const groups = board.items
    .filter(i => i.kind === 'group')
    .sort((a, b) => (a.kind === 'group' && b.kind === 'group' ? (a.step ?? 1e9) - (b.step ?? 1e9) || a.y - b.y || a.x - b.x : 0))
  const content = (i: Item) => i.kind === 'note' || i.kind === 'action' || i.kind === 'text' || (i.kind === 'card' && !i.for)
  const out: Section[] = groups.map(g => ({
    id: g.id,
    title: g.kind === 'group' ? g.title : '',
    step: g.kind === 'group' ? g.step : undefined,
    items: board.items.filter(i => content(i) && 'group' in i && i.group === g.id).sort(reading)
  }))
  const loose = board.items.filter(i => content(i) && !('group' in i && i.group)).sort(reading)
  if (loose.length) out.unshift({ id: null, title: '', items: loose })
  return out
}

const resultsFor = (board: Board, id: string) => board.items.filter(i => i.kind === 'card' && i.for === id)

/** Citations for a card's evidence, resolved against the records we have. */
function citationsOf(item: Item, records: Map<string, EvidenceRecord>, gh?: string): Citation[] | null {
  if (item.kind !== 'card' || (!item.evidence && !item.role)) return null
  return (item.evidence ?? []).map(id => records.get(id)).filter((r): r is EvidenceRecord => Boolean(r)).map(r => cite(r.ref, gh))
}

const STATUS = { defended: 'Defended', shaky: 'Shaky', cant_explain: "Can't explain" } as const

// --- Markdown ------------------------------------------------------------------------------------

export function toMarkdown(board: Board, evidence: EvidenceRecord[] = []): string {
  const records = new Map(evidence.map(r => [r.id, r]))
  const gh = githubRepoFrom(evidence)
  const cites = (item: Item) => {
    const list = citationsOf(item, records, gh)
    if (list === null) return ''
    if (list.length === 0) return '\n\n_Evidence: inferred_'
    return `\n\n_Evidence:_ ${list.map(c => (c.href?.startsWith('https://') ? `[${c.label}](${c.href})` : `\`${c.label}\``)).join(', ')}`
  }
  const quote = (text: string) => text.split('\n').map(l => `> ${l}`).join('\n')
  const lines = [`# ${board.name}`, '']
  for (const section of sections(board)) {
    if (section.title) lines.push(`## ${section.step ? `${section.step}. ` : ''}${section.title}`, '')
    for (const item of section.items) {
      if (item.kind === 'action') {
        const meta = [item.owner && `@${item.owner}`, item.due && `due ${item.due}`].filter(Boolean).join(', ')
        lines.push(`- [${item.done ? 'x' : ' '}] ${item.text}${meta ? ` (${meta})` : ''}`)
      } else if (item.kind === 'note') {
        lines.push(`- ${item.text}`)
      } else if (item.kind === 'text') {
        lines.push(item.text, '')
        continue
      } else if (item.kind === 'card') {
        lines.push('', `### ${item.title}${item.status ? ` · ${STATUS[item.status]}` : ''}`, '', item.body + cites(item), '')
        continue
      }
      for (const r of resultsFor(board, item.id)) if (r.kind === 'card') lines.push('', quote(`**${r.title}**\n\n${r.body}${cites(r)}`), '')
    }
    lines.push('')
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n'
}

// --- CSV -----------------------------------------------------------------------------------------

/** RFC 4180 quoting, and a leading quote on anything a spreadsheet would run as a formula. */
const cell = (value: unknown) => {
  let text = String(value ?? '')
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function toCsv(board: Board, evidence: EvidenceRecord[] = []): string {
  const records = new Map(evidence.map(r => [r.id, r]))
  const gh = githubRepoFrom(evidence)
  const rows = [['section', 'kind', 'text', 'owner', 'due', 'done', 'result', 'evidence', 'status']]
  for (const section of sections(board)) {
    for (const item of section.items) {
      const results = resultsFor(board, item.id).map(r => (r.kind === 'card' ? `${r.title}: ${r.body}` : '')).join('\n\n')
      const citations = citationsOf(item, records, gh)
      rows.push([
        section.title,
        item.kind === 'card' ? (item.role ?? (item.diagram ? `${item.diagram} diagram` : 'card')) : item.kind,
        item.kind === 'card' ? `${item.title}\n${item.body}` : textOf(item),
        item.kind === 'action' ? (item.owner ?? '') : '',
        item.kind === 'action' ? (item.due ?? '') : '',
        item.kind === 'action' ? (item.done ? 'yes' : 'no') : '',
        results,
        citations === null ? '' : citations.length ? citations.map(c => c.href ?? c.label).join(' ') : 'inferred',
        item.kind === 'card' && item.status ? STATUS[item.status] : ''
      ])
    }
  }
  return rows.map(r => r.map(cell).join(',')).join('\r\n') + '\r\n'
}

// --- HTML ----------------------------------------------------------------------------------------

const esc = (text: string) => text.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!)

/** A single page that opens anywhere: inline styles, no scripts, no remote assets. */
export function toHtml(board: Board, evidence: EvidenceRecord[] = []): string {
  const records = new Map(evidence.map(r => [r.id, r]))
  const gh = githubRepoFrom(evidence)
  const cites = (item: Item) => {
    const list = citationsOf(item, records, gh)
    if (list === null) return ''
    if (list.length === 0) return '<p class="cites"><span class="inferred">inferred</span></p>'
    return `<p class="cites">${list
      .map(c => (c.href?.startsWith('https://') ? `<a href="${esc(c.href)}" rel="noreferrer noopener">${esc(c.label)}</a>` : `<code title="${esc(c.open ?? '')}">${esc(c.label)}</code>`))
      .join(' ')}</p>`
  }
  const body: string[] = []
  for (const section of sections(board)) {
    const parts: string[] = []
    const list: string[] = []
    const flush = () => {
      if (list.length) parts.push(`<ul>${list.join('')}</ul>`)
      list.length = 0
    }
    for (const item of section.items) {
      const results = resultsFor(board, item.id)
        .map(r => (r.kind === 'card' ? `<blockquote><strong>${esc(r.title)}</strong><div class="pre">${esc(r.body)}</div>${cites(r)}</blockquote>` : ''))
        .join('')
      if (item.kind === 'action') {
        const meta = [item.owner && `@${item.owner}`, item.due && `due ${item.due}`].filter(Boolean).join(', ')
        list.push(`<li class="action${item.done ? ' done' : ''}"><span class="box">${item.done ? '✓' : ''}</span> ${esc(item.text)}${meta ? ` <small>${esc(meta)}</small>` : ''}${results}</li>`)
      } else if (item.kind === 'note') {
        list.push(`<li class="note">${esc(item.text)}${results}</li>`)
      } else if (item.kind === 'text') {
        flush()
        parts.push(`<p class="pre lead">${esc(item.text)}</p>`)
      } else if (item.kind === 'card') {
        flush()
        parts.push(
          `<article class="card${item.status ? ` ${item.status}` : ''}"><h3>${esc(item.title)}${item.status ? ` <span class="status">${STATUS[item.status]}</span>` : ''}</h3><div class="pre">${esc(item.body)}</div>${cites(item)}</article>`
        )
      }
    }
    flush()
    body.push(section.title ? `<section><h2>${section.step ? `<span class="step">${section.step}</span>` : ''}${esc(section.title)}</h2>${parts.join('')}</section>` : `<section>${parts.join('')}</section>`)
  }
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${esc(board.name)}</title>
<style>
:root { color-scheme: light dark; --ink: #1d1f24; --ink-2: #4a4f59; --paper: #f6f4ef; --surface: #fff; --line: #dedad2; --accent: #2f5bd3; --ok: #2c7a4b; --warn: #a86b00; --bad: #b4362c; }
@media (prefers-color-scheme: dark) { :root { --ink: #ecebe7; --ink-2: #b9b8b2; --paper: #1b1c1f; --surface: #26272b; --line: #3d3e44; --accent: #7c9cf5; --ok: #7fd3a0; --warn: #f0c070; --bad: #f08a80; } }
body { margin: 0; padding: 40px 24px; font: 15px/1.55 ui-sans-serif, system-ui, -apple-system, sans-serif; color: var(--ink); background: var(--paper); }
main { max-width: 980px; margin: 0 auto; }
h1 { font-size: 30px; margin: 0 0 8px; }
.meta { color: var(--ink-2); font-size: 13px; margin: 0 0 32px; }
h2 { font-size: 19px; margin: 36px 0 12px; display: flex; align-items: center; gap: 10px; }
.step { display: inline-grid; place-items: center; width: 26px; height: 26px; border-radius: 50%; background: var(--ink); color: var(--paper); font-size: 13px; }
section > .card { margin: 0 0 12px; }
.card { background: var(--surface); border: 1px solid var(--line); border-radius: 10px; padding: 14px 16px; }
.card h3 { margin: 0 0 8px; font-size: 15px; }
.card.defended { border-left: 4px solid var(--ok); } .card.shaky { border-left: 4px solid var(--warn); } .card.cant_explain { border-left: 4px solid var(--bad); }
.status { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: .05em; color: var(--ink-2); margin-left: 6px; }
.pre { white-space: pre-wrap; overflow-wrap: anywhere; }
.lead { font-size: 17px; font-weight: 600; }
ul { padding-left: 20px; } li { margin: 6px 0; }
li.action { list-style: none; margin-left: -20px; }
.box { display: inline-grid; place-items: center; width: 16px; height: 16px; border: 1.5px solid var(--ink-2); border-radius: 4px; font-size: 11px; vertical-align: -2px; }
li.done > :not(.box):not(blockquote) { color: var(--ink-2); text-decoration: line-through; }
small { color: var(--ink-2); }
blockquote { margin: 8px 0; padding: 8px 12px; border-left: 3px solid var(--accent); background: var(--surface); border-radius: 0 6px 6px 0; }
.cites { margin: 10px 0 0; font-size: 12px; display: flex; flex-wrap: wrap; gap: 6px; }
.cites a, .cites code { padding: 1px 8px; border: 1px solid var(--line); border-radius: 999px; color: var(--accent); text-decoration: none; font: 12px ui-monospace, monospace; }
.inferred { padding: 1px 8px; border: 1px dashed var(--bad); border-radius: 999px; color: var(--bad); }
</style>
</head>
<body>
<main>
<h1>${esc(board.name)}</h1>
<p class="meta">Exported ${esc(new Date().toISOString().slice(0, 16).replace('T', ' '))} UTC from Cognitive Defense Board</p>
${body.join('\n')}
</main>
</body>
</html>
`
}
