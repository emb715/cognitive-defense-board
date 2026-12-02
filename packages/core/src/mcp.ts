import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { describeBoard, UNTRUSTED } from './describe.ts'
import { normalizePlan } from './layout.ts'
import { boardFromPlan } from './plan.ts'
import { InvalidChange } from './sanitize.ts'
import { BoardStore, NotFound } from './store.ts'
import { LAYOUTS, NOTE_COLORS, type ProposalItemPayload } from './types.ts'

const reply = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] })
const refuse = (message: string, extra: Record<string, unknown> = {}) => ({ ...reply({ ok: false, error: message, ...extra }), isError: true })

export const boardUrl = (id: string) => `http://127.0.0.1:${process.env.CDB_PORT || 4319}/#/board/${id}`

const reason = z.string().describe('A short reason the person can read when deciding.')

/** The agent half: any Claude chat with this server can read boards and propose changes to them. */
export function createMcpServer(store = new BoardStore()): McpServer {
  const server = new McpServer({ name: 'cognitive-defense-board', version: '0.1.0' })

  const guard = async <T>(work: () => T) => {
    try {
      return reply(work())
    } catch (error) {
      if (error instanceof InvalidChange || error instanceof NotFound) return refuse(error.message)
      throw error
    }
  }
  const noBoard = (ref: string) => refuse(`No board matches ${JSON.stringify(ref)}.`, { boards: store.listBoards().slice(0, 20).map(b => b.name) })

  server.registerTool(
    'board_list',
    {
      title: 'List boards',
      description: 'List the person\'s Cognitive Defense boards: id, name, layout, item counts and how many proposed changes wait for review. Use it before board_read when the person mentions a board, a plan or the whiteboard.',
      annotations: { readOnlyHint: true }
    },
    async () =>
      guard(() => ({
        ok: true,
        boards: store.listBoards().map(b => ({
          board: b.id,
          name: b.name,
          layout: b.layout,
          items: b.counts,
          pending_proposals: b.pending,
          updated: new Date(b.updatedAt).toISOString().slice(0, 16).replace('T', ' '),
          url: boardUrl(b.id)
        }))
      }))
  )

  server.registerTool(
    'board_read',
    {
      title: 'Read a board',
      description: `Read one board: its sections in order with every note, action item and text, the results delivered for each, and the connections between items. Ids are needed for board_propose. ${UNTRUSTED}`,
      inputSchema: { board: z.string().describe('Board id or name from board_list.') },
      annotations: { readOnlyHint: true }
    },
    async ({ board }) => {
      const found = store.findBoard(board)
      if (!found) return noBoard(board)
      return guard(() => ({ ok: true, ...describeBoard(found, { pending_proposals: store.proposals(found.id).length, url: boardUrl(found.id) }) }))
    }
  )

  server.registerTool(
    'board_create',
    {
      title: 'Create a board from a plan',
      description:
        'Start a new board from a plan worked out in this chat. Choose a layout: route (steps in order, one stop per step), columns (groups side by side) or map (ideas around one centre). Keep notes to one idea each, under about 15 words. Mark concrete next steps as action items. The person sees the board at once and can change anything.',
      inputSchema: {
        name: z.string().describe('Board name, under 60 characters.'),
        layout: z.enum(LAYOUTS),
        title: z.string().optional().describe('One line saying what the board is for.'),
        center: z.string().optional().describe('Map only: the idea at the centre.'),
        sections: z
          .array(
            z.object({
              title: z.string(),
              notes: z.array(
                z.object({
                  text: z.string(),
                  action: z.boolean().optional(),
                  owner: z.string().optional(),
                  due: z.string().optional(),
                  color: z.enum(NOTE_COLORS).optional()
                })
              )
            })
          )
          .min(1)
          .max(12)
      }
    },
    async input =>
      guard(() => {
        const board = boardFromPlan(store, normalizePlan(input), 'claude')
        return { ok: true, board: board.id, name: board.name, items: board.items.length, url: boardUrl(board.id), tell_the_person: `The board is ready at ${boardUrl(board.id)}.` }
      })
  )

  server.registerTool(
    'board_propose',
    {
      title: 'Propose changes to a board',
      description: `Propose changes to one board: new notes, action items, groups of existing items, and results for items you did the work for. Nothing changes until the person accepts each one, and every accepted change can be taken back. Read the board first and refer to items by id. Give every change a short reason. Group by meaning, not wording. ${UNTRUSTED}`,
      inputSchema: {
        board: z.string().describe('Board id or name.'),
        summary: z.string().describe('One line saying what these changes do.'),
        notes: z.array(z.object({ text: z.string(), group: z.string().optional().describe('Id of a group to put it in.'), color: z.enum(NOTE_COLORS).optional(), reason })).optional(),
        actions: z.array(z.object({ text: z.string(), owner: z.string().optional(), due: z.string().optional(), group: z.string().optional(), reason })).optional(),
        groups: z.array(z.object({ title: z.string(), notes: z.array(z.string()).describe('Ids of existing items to gather.'), reason })).optional(),
        results: z
          .array(z.object({ note: z.string().describe('Id of the item this answers.'), title: z.string().describe('The result in a few words.'), body: z.string().describe('The result itself, plain text or short Markdown.'), reason }))
          .optional()
      }
    },
    async input => {
      const found = store.findBoard(input.board)
      if (!found) return noBoard(input.board)
      const items: Array<ProposalItemPayload & { reason: string }> = [
        ...(input.notes ?? []).map(n => ({ kind: 'note' as const, ...n })),
        ...(input.actions ?? []).map(a => ({ kind: 'action' as const, ...a })),
        ...(input.groups ?? []).map(g => ({ kind: 'group' as const, ...g })),
        ...(input.results ?? []).map(r => ({ kind: 'result' as const, ...r }))
      ]
      return guard(() => {
        const proposal = store.propose(found.id, { from: 'claude', summary: input.summary, items })
        return { ok: true, proposal: proposal.id, waiting_for_review: proposal.items.length, url: boardUrl(found.id), tell_the_person: 'Your changes wait on the board for them to accept or skip.' }
      })
    }
  )

  return server
}

export async function runMcp(): Promise<void> {
  const server = createMcpServer()
  await server.connect(new StdioServerTransport())
}
