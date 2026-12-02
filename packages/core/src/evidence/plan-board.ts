import type { BoardStore } from '../store.ts'
import type { Adapter, Collected, EvidenceRecord } from './types.ts'

export type PlanBoardInput = { store: BoardStore; board: string }

/**
 * The plan a piece of work started from: every section, note and action item on a board, with
 * results delivered for them. Plan vs. actual compares these with what the other sources show.
 */
export const planBoardAdapter: Adapter<PlanBoardInput> = {
  source: 'plan-board',
  async collect({ store, board: ref }): Promise<Collected> {
    const board = store.findBoard(ref)
    if (!board) return { records: [], links: [], warnings: [`No plan board matches "${ref}".`] }
    const byId = new Map(board.items.map(i => [i.id, i]))
    const records: EvidenceRecord[] = []
    const links: Collected['links'] = []
    const id = (item: string) => `plan:${board.id}:${item}`
    let order = 0
    const ordered = [...board.items].sort((a, b) => ('y' in a && 'y' in b ? a.y - b.y || a.x - b.x : 0))
    for (const item of ordered) {
      if (item.kind === 'arrow' || item.kind === 'stroke') continue
      const section = 'group' in item && item.group ? byId.get(item.group) : undefined
      const sectionTitle = section?.kind === 'group' ? section.title : undefined
      const results = board.items.filter(c => c.kind === 'card' && c.for === item.id)
      const base = { id: id(item.id), source: 'plan-board' as const, kind: 'plan_item' as const, at: board.createdAt + order++, ref: { kind: 'plan' as const, board: board.id, item: item.id } }
      switch (item.kind) {
        case 'group':
          records.push({ ...base, title: item.title, text: '', meta: { item: 'section', step: item.step, board: board.name } })
          break
        case 'note':
        case 'action':
        case 'text':
          records.push({
            ...base,
            title: item.text.split('\n')[0]!.slice(0, 200),
            text: [item.text, ...results.map(r => (r.kind === 'card' ? `Result: ${r.title}\n${r.body}` : ''))].join('\n\n').trim(),
            meta: {
              item: item.kind,
              section: sectionTitle,
              board: board.name,
              ...(item.kind === 'action' ? { owner: item.owner, due: item.due, done: Boolean(item.done) } : {}),
              results: results.length
            }
          })
          if (section) links.push({ from: id(section.id), to: id(item.id), why: 'contains' })
          break
        case 'card':
          if (!item.for) records.push({ ...base, title: item.title, text: item.body, meta: { item: 'card', section: sectionTitle, board: board.name } })
          break
      }
    }
    for (const arrow of board.items) {
      if (arrow.kind === 'arrow' && byId.has(arrow.from) && byId.has(arrow.to)) links.push({ from: id(arrow.from), to: id(arrow.to), why: 'mentions' })
    }
    return { records, links, warnings: [] }
  }
}
