import { collectChange, type Adapters } from '../evidence/collect.ts'
import type { Change, EvidenceStore } from '../evidence/store.ts'
import type { CommandRunner } from '../evidence/types.ts'
import { GAP } from '../geometry.ts'
import { uid } from '../ids.ts'
import type { ModelRunner } from '../model.ts'
import { InvalidChange } from '../sanitize.ts'
import type { BoardStore } from '../store.ts'
import type { Board, ItemData } from '../types.ts'
import { buildWhatHappened } from './build.ts'

/**
 * Review a PR stack: a change that covers several PRs gets one child change per PR, each with its
 * own "What happened" board, in dependency order, plus an overview board that walks the stack.
 *
 * Storage: `change_children (parent, child, position)` links a parent to its per-PR children;
 * `stacks (parent, board)` names the overview board. The parent keeps its own combined board in
 * `changes.board`, untouched.
 */

/** One PR a change collected, as the stack needs it. */
export type StackPr = {
  record: string
  number: number
  title: string
  head: string | null
  base: string | null
  mergedAt: string | null
  createdAt: string | null
  url: string | null
  /** The PR's commit SHAs, to tell a PR built on another even when both come from one branch. */
  commits?: string[]
}

/** B builds on A: B's base is A's head, or B carries every commit of A and more. */
export function buildsOn(b: StackPr, a: StackPr): boolean {
  if (a === b) return false
  if (b.base && a.head && b.base === a.head && a.head !== b.head) return true
  const theirs = a.commits ?? []
  const ours = b.commits ?? []
  if (theirs.length === 0 || ours.length <= theirs.length) return false
  const mine = new Set(ours)
  return theirs.every(c => mine.has(c))
}

export type StackChild = { change: string; name: string; pr: number | null; position: number; board: string | null }
export type Stack = { parent: string; board: string | null; children: StackChild[] }

type Deps = {
  boards: BoardStore
  evidence: EvidenceStore
  runner: ModelRunner
  run?: CommandRunner
  projectsDir?: string
  adapters: Adapters
  /** Where snapshots for the dependents scan live; buildWhatHappened's default otherwise. */
  home?: string
}

/** The section title that marks what explainStack placed on the overview board. */
export const STACK_SECTION = 'PR stack'
const TITLE_PREFIX = 'PR stack: '
const CARD_W = 340
const CARD_H = 240

const text = (v: unknown) => (typeof v === 'string' && v ? v : null)

/** The PR records a change collected, with number, title, branches, dates and link. */
export function prsOf(evidence: EvidenceStore, changeId: string): StackPr[] {
  const { records } = evidence.timeline(changeId, { kinds: ['pr'], limit: 2000 })
  return records.map(r => {
    const ref = r.ref as { number?: number; url?: string }
    const number = Number(r.meta.number ?? ref.number ?? 0)
    return {
      record: r.id,
      number,
      title: r.title.replace(/^#\d+\s*/, ''),
      head: text(r.meta.head),
      base: text(r.meta.base),
      mergedAt: text(r.meta.mergedAt),
      createdAt: text(r.meta.createdAt),
      url: text(ref.url),
      commits: Array.isArray(r.meta.commits) ? (r.meta.commits as unknown[]).filter((c): c is string => typeof c === 'string') : []
    }
  })
}

/** When a PR landed, or else was opened; unknown sorts last. */
const when = (pr: StackPr) => {
  const at = Date.parse(pr.mergedAt ?? pr.createdAt ?? '')
  return Number.isNaN(at) ? Infinity : at
}
const byDate = (a: StackPr, b: StackPr) => when(a) - when(b) || a.number - b.number

/**
 * Dependency order: a PR whose base is another PR's head comes after it. Among PRs free to go
 * next, the earlier merged (or opened) goes first. A cycle falls back to plain number order.
 */
export function stackOrder(prs: StackPr[]): StackPr[] {
  const after = new Map<StackPr, StackPr[]>(prs.map(p => [p, []]))
  const waiting = new Map<StackPr, number>(prs.map(p => [p, 0]))
  for (const pr of prs) {
    for (const below of prs) {
      if (buildsOn(pr, below)) {
        after.get(below)!.push(pr)
        waiting.set(pr, waiting.get(pr)! + 1)
      }
    }
  }
  const out: StackPr[] = []
  const ready = prs.filter(p => waiting.get(p) === 0)
  while (ready.length) {
    ready.sort(byDate)
    const next = ready.shift()!
    out.push(next)
    for (const pr of after.get(next)!) {
      waiting.set(pr, waiting.get(pr)! - 1)
      if (waiting.get(pr) === 0) ready.push(pr)
    }
  }
  return out.length === prs.length ? out : [...prs].sort((a, b) => a.number - b.number)
}

/** A parent's children in order, the PR each covers, its board, and the overview board. */
export function stackOf(evidence: EvidenceStore, parentId: string): Stack {
  evidence.change(parentId)
  const rows = evidence.db
    .prepare(`select child, position from change_children where parent = ? order by position`)
    .all(parentId) as Array<{ child: string; position: number }>
  const overview = evidence.db.prepare(`select board from stacks where parent = ?`).get(parentId) as { board: string } | undefined
  return {
    parent: parentId,
    board: overview?.board ?? null,
    children: rows.map(row => {
      const child = evidence.change(row.child)
      return { change: child.id, name: child.name, pr: child.scope.prs?.[0] ?? null, position: row.position, board: child.board }
    })
  }
}

/** Bump the shared clock so open pages notice. */
const tick = (evidence: EvidenceStore) => evidence.db.prepare(`update meta set value = cast(value as integer) + 1 where key = 'clock'`).run()

function setChild(evidence: EvidenceStore, parent: string, child: string, position: number): void {
  evidence.db
    .prepare(`insert into change_children (parent, child, position) values (?, ?, ?) on conflict (parent, child) do update set position = excluded.position`)
    .run(parent, child, position)
  tick(evidence)
}

function setOverview(evidence: EvidenceStore, parent: string, board: string): void {
  evidence.db.prepare(`insert into stacks (parent, board) values (?, ?) on conflict (parent) do update set board = excluded.board`).run(parent, board)
  tick(evidence)
}

/** The child change for one PR: the one a previous run made, else a new one scoped to that PR. */
function childFor(evidence: EvidenceStore, parent: Change, pr: StackPr, existing: StackChild[]): Change {
  const known = existing.find(c => c.pr === pr.number)
  if (known) return evidence.change(known.change)
  return evidence.createChange(`#${pr.number} ${pr.title}`, {
    repo: parent.scope.repo,
    prs: [pr.number],
    sessions: parent.scope.sessions,
    transcripts: parent.scope.transcripts,
    paths: parent.scope.paths
  })
}

const day = (iso: string | null) => (iso ? iso.slice(0, 10) : null)

/** The overview card for one PR: what its own board says, the branches, and where its board is. */
function prCard(pr: StackPr, board: Board | null): string {
  const summary = board?.items.find(i => i.kind === 'card' && i.role === 'summary')
  const landed = day(pr.mergedAt) ? `merged ${day(pr.mergedAt)}` : 'not merged'
  return [
    summary && summary.kind === 'card' ? summary.body : 'No summary yet.',
    `${pr.base ?? '?'} → ${pr.head ?? '?'}, ${landed}`,
    board ? `Board: #/board/${board.id}` : ''
  ]
    .filter(Boolean)
    .join('\n')
}

/** The overview items: a title, one "PR stack" section, a card per PR and arrows between them. */
export function layoutStack(parentName: string, prs: StackPr[], boards: Array<Board | null>): Array<ItemData & { id: string }> {
  const group = uid('i')
  const ids = prs.map(() => uid('i'))
  const cards = prs.map((pr, i): ItemData & { id: string } => ({
    id: ids[i]!,
    kind: 'card',
    title: `#${pr.number} ${pr.title}`,
    body: prCard(pr, boards[i] ?? null),
    by: 'claude',
    role: 'summary',
    evidence: [pr.record],
    group,
    x: GAP + i * (CARD_W + GAP * 3),
    y: 64,
    w: CARD_W,
    h: CARD_H
  }))
  const arrows = prs.slice(1).map((pr, i): ItemData & { id: string } => ({
    id: uid('i'),
    kind: 'arrow',
    from: ids[i]!,
    to: ids[i + 1]!,
    label: buildsOn(pr, prs[i]!) ? 'builds on' : 'then',
    evidence: [prs[i]!.record, pr.record]
  }))
  return [
    { id: uid('i'), kind: 'text', text: `${TITLE_PREFIX}${parentName}`, size: 'title', x: 0, y: -120 },
    { id: group, kind: 'group', title: STACK_SECTION, color: 'blue', x: 0, y: 0, w: GAP * 2 + prs.length * CARD_W + (prs.length - 1) * GAP * 3, h: 64 + CARD_H + GAP },
    ...cards,
    ...arrows
  ]
}

/** What a previous run placed on the overview: its title, its section and the summary cards in it. */
export function stackItems(board: Board): string[] {
  const groups = new Set(board.items.filter(i => i.kind === 'group' && i.title === STACK_SECTION).map(i => i.id))
  return board.items
    .filter(
      i =>
        groups.has(i.id) ||
        (i.kind === 'card' && i.role === 'summary' && i.group !== undefined && groups.has(i.group)) ||
        (i.kind === 'text' && i.text.startsWith(TITLE_PREFIX))
    )
    .map(i => i.id)
}

/**
 * Explain each PR of a change on its own board, in dependency order, then lay the overview out.
 * One model call per PR. A re-run reuses the children and replaces only what it placed.
 */
export async function explainStack(
  deps: Deps,
  parentId: string,
  options: { signal?: AbortSignal; onProgress?: (text: string) => void } = {}
): Promise<Stack> {
  const parent = deps.evidence.change(parentId)
  const prs = stackOrder(prsOf(deps.evidence, parentId))
  if (prs.length < 2) throw new InvalidChange('A PR stack needs at least two PRs collected on this change. Add the PRs to its scope and collect again.')
  const say = options.onProgress ?? (() => {})
  const stopped = () => {
    if (options.signal?.aborted) throw new Error('Stopped.')
  }

  // A PR dropped from the scope leaves the stack; its child change stays a change of its own.
  for (const gone of stackOf(deps.evidence, parentId).children.filter(c => !prs.some(p => p.number === c.pr))) {
    deps.evidence.db.prepare(`delete from change_children where parent = ? and child = ?`).run(parentId, gone.change)
  }

  const boards: Array<Board | null> = []
  for (const [i, pr] of prs.entries()) {
    stopped()
    const label = `PR ${i + 1} of ${prs.length}: #${pr.number}`
    const child = childFor(deps.evidence, parent, pr, stackOf(deps.evidence, parentId).children)
    setChild(deps.evidence, parentId, child.id, i)
    say(`${label}, collecting`)
    await collectChange(deps.boards, deps.evidence, child.id, deps.adapters, { run: deps.run, projectsDir: deps.projectsDir })
    stopped()
    say(`${label}, explaining`)
    const built = await buildWhatHappened({ boards: deps.boards, evidence: deps.evidence, runner: deps.runner, home: deps.home }, child.id, { signal: options.signal })
    boards.push(built.board)
  }
  stopped()

  say('Laying out the stack overview')
  const items = layoutStack(parent.name, prs, boards)
  const known = stackOf(deps.evidence, parentId).board
  const existing = known ? deps.boards.findBoard(known) : null
  if (existing) {
    deps.boards.apply(existing.id, [...stackItems(existing).map(id => ({ op: 'del' as const, id })), ...items.map(item => ({ op: 'put' as const, item }))], { actor: 'claude', label: 'Explained the stack again' })
  } else {
    const board = deps.boards.createBoard({ name: `${TITLE_PREFIX}${parent.name}`, layout: 'free' }, items, 'claude')
    setOverview(deps.evidence, parentId, board.id)
  }
  return stackOf(deps.evidence, parentId)
}
