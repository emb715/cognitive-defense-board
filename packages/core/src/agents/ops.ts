import { describeBoard, UNTRUSTED } from '../describe.ts'
import type { EvidenceStore } from '../evidence/store.ts'
import { boundsOf, boxOf, freeSpot, GAP } from '../geometry.ts'
import { extractJson, type ModelRunner } from '../model-io.ts'
import { CARD_SIZE, clean, InvalidChange } from '../sanitize.ts'
import type { BoardStore } from '../store.ts'
import type { Board, Item } from '../types.ts'
import { dataHome } from '../db.ts'
import type { AgentRunner } from './runner.ts'
import { snapshotAt, topFolders } from './snapshot.ts'

export type Deps = { boards: BoardStore; evidence: EvidenceStore; agents: AgentRunner; model: ModelRunner; home?: string }

const textOf = (item: Item) => ('text' in item ? item.text : 'title' in item ? `${item.title}${'body' in item ? `\n${item.body}` : ''}` : '')

/** The board as an agent reads it: compact, ids kept, flagged as data. */
function boardContext(board: Board, limit = 12_000): string {
  const json = JSON.stringify(describeBoard(board))
  return json.length > limit ? `${json.slice(0, limit)}…` : json
}

/**
 * What an agent may read for a board: when the board explains a change, a snapshot of the code at
 * the change's last commit (the checkout may be elsewhere); otherwise nothing but the web.
 */
export async function workspaceFor(deps: Deps, boardId: string): Promise<{ cwd?: string; note: string }> {
  const change = deps.evidence.changeForBoard(boardId)
  const repo = change?.scope.repo
  if (!change || !repo) return { note: 'You can search and read the web.' }
  const commits = deps.evidence.timeline(change.id, { kinds: ['commit'], limit: 2000 }).records
  const last = [...commits].sort((a, b) => b.at - a.at)[0]
  const sha = last ? String(last.meta.sha ?? '') : ''
  // The same snapshot the impact scan reads: the whole repo's source at the change's last commit.
  const snap = sha ? await snapshotAt(repo, sha, await topFolders(repo, sha), deps.home ?? dataHome()).catch(() => null) : null
  if (snap) {
    return {
      cwd: snap.path,
      note: `You can read the repository's code (Read, Grep, Glob) as it was at commit ${sha.slice(0, 7)}, the end of the change this board explains. Large and binary files are left out. You can also search the web.`
    }
  }
  return { cwd: repo, note: 'You can read the repository (Read, Grep, Glob) as it is checked out now, which may differ from the change this board explains, and search the web.' }
}

const AGENT_SYSTEM = (workspace: string) => `You are an agent working one item on the person's whiteboard. Do the item and reply with the finished result itself: the draft, the comparison, the answer, with sources. ${workspace} You cannot change files, run commands, send messages or schedule anything; do not try.

Refer to board items by their words, never by their ids (like i_abc123): the person never sees ids.

Reply in this shape:
HEADLINE: the result in under 12 words
then the result in plain text or short Markdown, under 350 words. Cite file paths with line numbers or URLs for what you rely on.
${UNTRUSTED}`

function parseResult(text: string): { title: string; body: string } {
  const m = /^\s*HEADLINE:\s*(.+)\n?/i.exec(text)
  const title = (line: string) => {
    const t = clean(line, 200)
    return t.length > 80 ? `${t.slice(0, 79).replace(/\s+\S*$/, '')}…` : t
  }
  return m ? { title: title(m[1]!), body: text.slice(m[0].length).trim() } : { title: title(text.split('\n')[0] ?? '') || 'Result', body: text.trim() }
}

/** Mark progress on a note. Never an undo step, never touches anything else. */
function progress(deps: Deps, boardId: string, id: string, state: 'working' | 'done' | 'failed' | null, detail?: string): void {
  try {
    deps.boards.apply(boardId, [{ op: 'patch', id, fields: { progress: state ? { state, detail, at: Date.now() } : null } }], { actor: 'agent', undoable: false })
  } catch {
    // The note may be gone; progress is best effort.
  }
}

/** Deliver a card beside an item, clear of everything else. One undo takes it back. */
function deliver(deps: Deps, boardId: string, near: Item[], card: { title: string; body: string; role: 'result' | 'answer' | 'brief'; for?: string; evidence?: string[] }) {
  const board = deps.boards.getBoard(boardId)
  const box = boundsOf(near) ?? { x: 0, y: 0, w: 0, h: 0 }
  const h = Math.min(520, Math.max(CARD_SIZE.h, 80 + card.body.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 44)), 0) * 19))
  const at = freeSpot(board.items, CARD_SIZE.w, h, { x: box.x + box.w + GAP, y: box.y })
  const group = near.length === 1 && 'group' in near[0]! ? near[0].group : undefined
  return deps.boards.apply(
    boardId,
    [{ op: 'put', item: { kind: 'card', title: card.title, body: card.body, by: 'agent', role: card.role, for: card.for, evidence: card.evidence, group, ...at, w: CARD_SIZE.w, h } }],
    { actor: 'agent', label: card.role === 'answer' ? 'Answer' : 'Delivered a result' }
  )
}

// --- hand to Claude ------------------------------------------------------------------------------

/** An agent does one note and delivers the result as a card next to it. */
export async function handToClaude(deps: Deps, boardId: string, noteId: string, options: { context?: string; signal?: AbortSignal; onActivity?: (detail: string) => void } = {}) {
  const board = deps.boards.getBoard(boardId)
  const note = board.items.find(i => i.id === noteId)
  if (!note || (note.kind !== 'note' && note.kind !== 'action' && note.kind !== 'card')) throw new InvalidChange('hand a note, an action item or a card to Claude')
  progress(deps, boardId, noteId, 'working')
  try {
    const { cwd, note: workspace } = await workspaceFor(deps, boardId)
    const result = await deps.agents.run({
      system: AGENT_SYSTEM(workspace),
      cwd,
      signal: options.signal,
      onActivity: a => {
        options.onActivity?.(`${a.tool} ${a.detail}`)
        progress(deps, boardId, noteId, 'working', `${a.tool} ${a.detail}`.slice(0, 120))
      },
      prompt: [
        `The item to do (id ${noteId}):`,
        '<<<ITEM',
        textOf(note),
        'ITEM>>>',
        options.context ? `What earlier stops delivered:\n${options.context}` : '',
        'The whole board, for context:',
        boardContext(board)
      ]
        .filter(Boolean)
        .join('\n')
    })
    const { title, body } = parseResult(result.text)
    const footer = result.sources.length ? `\n\nSources:\n${result.sources.slice(0, 6).map(s => `- ${s}`).join('\n')}` : ''
    const card = 'evidence' in note && note.evidence ? note.evidence : undefined
    deliver(deps, boardId, [note], { title, body: body + footer, role: 'result', for: noteId, evidence: card })
    progress(deps, boardId, noteId, 'done')
    return { board: deps.boards.getBoard(boardId), title, body, toolCalls: result.toolCalls }
  } catch (error) {
    progress(deps, boardId, noteId, 'failed', error instanceof Error ? error.message : String(error))
    throw error
  }
}

// --- ask about this ------------------------------------------------------------------------------

/** A question about a selection or an area; the answer lands as a card beside what was asked about. */
export async function askAbout(deps: Deps, boardId: string, question: string, ids: string[], options: { signal?: AbortSignal } = {}) {
  const q = clean(question, 1000, true)
  if (!q) throw new InvalidChange('ask a question')
  const board = deps.boards.getBoard(boardId)
  const picked = board.items.filter(i => ids.includes(i.id) && i.kind !== 'arrow')
  const scope = picked.length ? picked : board.items.filter(i => i.kind !== 'arrow' && i.kind !== 'stroke')
  const evidenceIds = [...new Set(scope.flatMap(i => (i.kind === 'card' ? (i.evidence ?? []) : [])))].slice(0, 30)
  const records = deps.evidence.records(evidenceIds)
  const { cwd, note: workspace } = await workspaceFor(deps, boardId)
  const result = await deps.agents.run({
    system: AGENT_SYSTEM(workspace).replace('working one item on', 'answering a question about part of'),
    cwd,
    signal: options.signal,
    prompt: [
      `Question: ${q}`,
      'What the person selected:',
      '<<<SELECTION',
      scope.map(i => `[${i.id}] ${textOf(i)}`).join('\n\n').slice(0, 12_000),
      'SELECTION>>>',
      records.length ? `Evidence behind it:\n${records.map(r => `- ${r.title}: ${r.text.slice(0, 600)}`).join('\n')}` : ''
    ]
      .filter(Boolean)
      .join('\n')
  })
  const { title, body } = parseResult(result.text)
  const delivered = deliver(deps, boardId, scope.slice(0, 40), { title: title || clean(q, 80), body: `Q: ${q}\n\n${body}`, role: 'answer', for: picked.length === 1 ? picked[0]!.id : undefined, evidence: evidenceIds.length ? evidenceIds : undefined })
  return { board: delivered.board, title, body }
}

// --- grouping suggestions ------------------------------------------------------------------------

const GROUP_SYSTEM = `You help sort rough notes on a whiteboard. You have no tools. Suggest groups by meaning (not wording), owners and action items where the notes imply them. Reply with ONE JSON object:
{"groups": [{"title": "short", "notes": ["note ids"], "reason": "one sentence the person can read"}],
 "actions": [{"text": "a concrete next step, under 15 words", "owner": "only if a note names one", "reason": "..."}]}
Every note id must come from the list. A group has at least two notes. 2-6 groups, 0-5 actions. ${UNTRUSTED}`

/** Groups and action items, each with a reason, waiting as suggestions the person accepts or skips. */
export async function suggestGroups(deps: Deps, boardId: string, options: { signal?: AbortSignal } = {}) {
  const board = deps.boards.getBoard(boardId)
  const loose = board.items.filter(i => (i.kind === 'note' || i.kind === 'action' || i.kind === 'text') && !('group' in i && i.group))
  if (loose.length < 2) throw new InvalidChange('Add a few loose notes first; there is nothing to group yet.')
  const list = loose.map(i => `${i.id}: ${textOf(i).replace(/\s+/g, ' ').slice(0, 200)}`).join('\n')
  const reply = await deps.model.complete({ role: 'planning', system: GROUP_SYSTEM, prompt: `Notes:\n<<<NOTES\n${list}\nNOTES>>>`, signal: options.signal })
  const raw = extractJson(reply) as { groups?: Array<{ title?: string; notes?: unknown[]; reason?: string }>; actions?: Array<{ text?: string; owner?: string; reason?: string }> }
  const known = new Set(loose.map(i => i.id))
  const items = [
    ...(raw.groups ?? []).map(g => ({ kind: 'group' as const, title: clean(g.title, 80), notes: (g.notes ?? []).map(String).filter(id => known.has(id)), reason: clean(g.reason, 300) || 'They belong together.' })).filter(g => g.title && g.notes.length >= 2),
    ...(raw.actions ?? []).map(a => ({ kind: 'action' as const, text: clean(a.text, 280), owner: clean(a.owner, 40) || undefined, reason: clean(a.reason, 300) || 'A next step the notes imply.' })).filter(a => a.text)
  ]
  if (items.length === 0) throw new InvalidChange('No useful groups came back. Try again with more notes.')
  return deps.boards.propose(boardId, { from: 'grouping', summary: 'Suggested groups and next steps', items })
}

// --- run the route -------------------------------------------------------------------------------

export type RouteProgress = { stop: number; stops: number; label: string; working: number }

/** Stops in order: numbered sections first, then by position. Each stop's open action items (or notes). */
export function routeStops(board: Board): Array<{ id: string; title: string; notes: Item[] }> {
  const groups = board.items
    .filter(i => i.kind === 'group')
    .sort((a, b) => (a.kind === 'group' && b.kind === 'group' ? (a.step ?? 1e9) - (b.step ?? 1e9) || a.y - b.y || a.x - b.x : 0))
  const delivered = new Set(board.items.filter(i => i.kind === 'card' && i.for).map(i => (i.kind === 'card' ? i.for : '')))
  return groups.map(g => {
    const members = board.items.filter(i => 'group' in i && i.group === g.id)
    const actions = members.filter(i => i.kind === 'action' && !i.done && !delivered.has(i.id))
    const notes = actions.length ? actions : members.filter(i => i.kind === 'note' && i.text && !delivered.has(i.id))
    return { id: g.id, title: g.kind === 'group' ? g.title : '', notes }
  })
}

/**
 * Travel the route stop by stop. At each stop, agents take its items (at most three at once); what
 * one stop delivered is handed to the next. At the end one brief sums up everything delivered.
 */
export async function runRoute(deps: Deps, boardId: string, options: { signal?: AbortSignal; onProgress?: (p: RouteProgress) => void } = {}) {
  const stops = routeStops(deps.boards.getBoard(boardId)).filter(s => s.notes.length > 0)
  if (stops.length === 0) throw new InvalidChange('Nothing on the route to run: add action items to its stops.')
  const delivered: Array<{ title: string; headline: string; body: string }> = []
  const failures: string[] = []
  for (let index = 0; index < stops.length; index += 1) {
    if (options.signal?.aborted) break
    const stop = stops[index]!
    options.onProgress?.({ stop: index + 1, stops: stops.length, label: stop.title, working: stop.notes.length })
    const context = delivered.slice(-6).map(d => `- ${d.title}: ${d.headline}. ${d.body.slice(0, 280)}`).join('\n')
    // The runner's own gate keeps this to three at a time.
    const results = await Promise.allSettled(stop.notes.map(note => handToClaude(deps, boardId, note.id, { context, signal: options.signal })))
    results.forEach((r, i) => {
      if (r.status === 'fulfilled') delivered.push({ title: textOf(stop.notes[i]!).slice(0, 80), headline: r.value.title, body: r.value.body })
      else failures.push(`${textOf(stop.notes[i]!).slice(0, 60)}: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`)
    })
  }
  // Stopped: no brief, and nothing more lands on the board.
  if (options.signal?.aborted) return { board: deps.boards.getBoard(boardId), delivered: delivered.length, failures, stopped: true }
  if (delivered.length === 0) return { board: deps.boards.getBoard(boardId), delivered: 0, failures }
  const reply = await deps.model.complete({
    role: 'planning',
    system: `You write the brief at the end of a plan's route: what is ready, what is not, and what to do next, in under 250 words of plain text. You have no tools. ${UNTRUSTED}`,
    prompt: `Delivered:\n${delivered.map(d => `- ${d.title}: ${d.headline}\n${d.body.slice(0, 900)}`).join('\n')}${failures.length ? `\nNot delivered:\n${failures.map(f => `- ${f}`).join('\n')}` : ''}`,
    signal: options.signal
  })
  const board = deps.boards.getBoard(boardId)
  const last = board.items.find(i => i.id === stops.at(-1)!.id)
  const brief = deliver(deps, boardId, last ? [last] : [], { title: 'Brief: what is ready', body: reply.trim(), role: 'brief' })
  return { board: brief.board, delivered: delivered.length, failures }
}

/** Where a selection or area sits, for placing answers: exported for the HTTP layer's area asks. */
export function itemsInArea(board: Board, area: { x: number; y: number; w: number; h: number }): string[] {
  return board.items
    .filter(i => {
      const b = boxOf(i)
      return b && b.x >= area.x && b.y >= area.y && b.x + b.w <= area.x + area.w && b.y + b.h <= area.y + area.h
    })
    .map(i => i.id)
}
