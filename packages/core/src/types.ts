/** The board's data model. Shared by the store, the MCP tools, the HTTP API and the web canvas. */

export const NOTE_COLORS = ['yellow', 'peach', 'pink', 'green', 'blue', 'purple'] as const
export type NoteColor = (typeof NOTE_COLORS)[number]

export const LAYOUTS = ['route', 'columns', 'map'] as const
export type Layout = (typeof LAYOUTS)[number]

type Box = { x: number; y: number; w: number; h: number }

export type NoteItem = Box & { kind: 'note'; text: string; color: NoteColor; group?: string }
export type ActionItem = Box & {
  kind: 'action'
  text: string
  owner?: string
  due?: string
  done?: boolean
  group?: string
}
export type TextItem = { kind: 'text'; x: number; y: number; text: string; size: 'body' | 'large' | 'title'; group?: string }
export type GroupItem = Box & { kind: 'group'; title: string; color?: NoteColor; step?: number }
export type ArrowItem = { kind: 'arrow'; from: string; to: string; label?: string }
/** A result Claude or an agent delivered, usually beside the note it answers. */
export type CardItem = Box & {
  kind: 'card'
  title: string
  body: string
  for?: string
  by: 'claude' | 'agent' | 'you'
  group?: string
}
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
