/** The board's data model. Shared by the store, the MCP tools, the HTTP API and the web canvas. */

export const NOTE_COLORS = ['yellow', 'peach', 'pink', 'green', 'blue', 'purple'] as const
export type NoteColor = (typeof NOTE_COLORS)[number]

export const LAYOUTS = ['route', 'columns', 'map'] as const
export type Layout = (typeof LAYOUTS)[number]

type Box = { x: number; y: number; w: number; h: number }

export type NoteItem = Box & { kind: 'note'; text: string; color: NoteColor; group?: string; progress?: Progress }
export type ActionItem = Box & {
  kind: 'action'
  text: string
  owner?: string
  due?: string
  done?: boolean
  group?: string
  progress?: Progress
}
export type TextItem = { kind: 'text'; x: number; y: number; text: string; size: 'body' | 'large' | 'title'; group?: string }
export type GroupItem = Box & { kind: 'group'; title: string; color?: NoteColor; step?: number }
/** `evidence`: what backs the connection the arrow claims (an import line, shared commits), like a card's. */
export type ArrowItem = { kind: 'arrow'; from: string; to: string; label?: string; evidence?: string[] }
/**
 * What a card is for. The "What happened" roles follow the whiteboard test's five questions:
 * how it works (overview, sequence, lifecycle), why X and not Y (decision), what if an actor is hostile (boundary),
 * what data structure and why (data), where it fails (failure, invariant); plus the change map,
 * system impact, risks, plan vs. actual, timeline, the system context (context) and the glossary.
 */
export const CARD_ROLES = [
  'result', 'answer', 'summary', 'overview', 'sequence', 'lifecycle', 'requirement', 'area', 'impact', 'decision', 'data', 'boundary', 'failure', 'invariant',
  'risk', 'loose_end', 'follow_up', 'plan', 'timeline', 'study', 'brief', 'diff', 'context', 'glossary'
] as const
export type CardRole = (typeof CARD_ROLES)[number]
export const DEFENSE_STATUSES = ['defended', 'shaky', 'cant_explain'] as const
export type DefenseStatus = (typeof DEFENSE_STATUSES)[number]
/** Diagrams a person can add to any board: the card's body alone holds the drawing, in its kind's text format. */
export const DIAGRAM_KINDS = ['flow', 'sequence', 'lifecycle', 'options', 'data', 'risk', 'threat'] as const
export type DiagramKind = (typeof DIAGRAM_KINDS)[number]

/**
 * A card: a result Claude or an agent delivered, or a finding on a "What happened" board.
 * `evidence` lists the evidence record ids it rests on; a card without any is "inferred".
 */
export type CardItem = Box & {
  kind: 'card'
  title: string
  body: string
  for?: string
  by: 'claude' | 'agent' | 'you'
  group?: string
  role?: CardRole
  evidence?: string[]
  /** The area of the change this card is about, for Defense mode. */
  area?: string
  /** What the latest Defense drill showed about this card's area. */
  status?: DefenseStatus
  /** A diagram drawn from this card's body alone (see `parseDiagramCard`), not from the cards beside it. */
  diagram?: DiagramKind
  /** Where you dragged the parts of the diagram this card draws, by part id, in the drawing's own units. */
  placed?: Placed
}

/** Hand-placed positions of a drawing's parts; parts left out keep their automatic place. */
export type Placed = Record<string, { x: number; y: number }>

/** Work in progress on a note: an agent is on it, finished, or failed. Never an undo step. */
export type Progress = { state: 'working' | 'done' | 'failed'; detail?: string; at: number }
export type StrokeItem = { kind: 'stroke'; x: number; y: number; points: number[]; color: string; width: number }

export type ItemData = NoteItem | ActionItem | TextItem | GroupItem | ArrowItem | CardItem | StrokeItem
export type ItemKind = ItemData['kind']
export type Item = ItemData & { id: string; z: number; rev: number }

export type BoardMeta = {
  id: string
  name: string
  layout: Layout | 'free'
  createdAt: number
  updatedAt: number
  rev: number
}
export type Board = BoardMeta & { items: Item[] }

/** One change to a board. Every mutation is a list of these, applied as one batch. */
export type Change =
  | { op: 'put'; item: ItemData & { id?: string; z?: number } }
  | { op: 'patch'; id: string; fields: Record<string, unknown> }
  | { op: 'del'; id: string }

export type Actor = 'you' | 'claude' | 'agent' | 'system'

export type BatchResult = { batch: number; board: Board; ids: string[] }

// --- proposals -----------------------------------------------------------------------------------

export type ProposalItemPayload =
  | { kind: 'note'; text: string; color?: NoteColor; group?: string }
  | { kind: 'action'; text: string; owner?: string; due?: string; group?: string }
  | { kind: 'group'; title: string; notes: string[] }
  | { kind: 'result'; note: string; title: string; body: string }

export type ProposalState = 'pending' | 'accepted' | 'skipped' | 'taken_back'

export type ProposalItem = {
  id: string
  proposal: string
  payload: ProposalItemPayload
  reason: string
  state: ProposalState
  receipt?: number
}

export type Proposal = {
  id: string
  board: string
  from: string
  summary: string
  at: number
  items: ProposalItem[]
  /** The comment thread whose agent reply suggested these, if any. */
  thread?: string
}

// --- plans ---------------------------------------------------------------------------------------

/** What a plan description becomes before layout. Claude writes this; the layout places it. */
export type PlanSpec = {
  name: string
  layout: Layout
  title?: string
  /** For a map: the idea at the centre. */
  center?: string
  sections: Array<{
    title: string
    notes: Array<{ text: string; action?: boolean; owner?: string; due?: string; color?: NoteColor }>
  }>
}

export const LIMITS = {
  text: 280,
  title: 80,
  reason: 300,
  cardBody: 4000,
  items: 2000,
  sections: 12,
  notesPerSection: 12,
  proposalItems: 40,
  name: 80
} as const
