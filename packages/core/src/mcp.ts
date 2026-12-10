import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { describeBoard, UNTRUSTED } from './describe.ts'
import { normalizePlan } from './layout.ts'
import { DefenseStore } from './defense/defense.ts'
import { listSessions } from './evidence/claude-code.ts'
import { collectChange } from './evidence/collect.ts'
import { cite, githubRepoFrom } from './evidence/provenance.ts'
import { toCsv, toHtml, toMarkdown } from './export.ts'
import { boardFromPlan } from './plan.ts'
import { InvalidChange } from './sanitize.ts'
import { createServices, type Services } from './services.ts'
import { BoardStore, NotFound } from './store.ts'
import { allRecords, buildWhatHappened, packFor } from './whathappened/build.ts'
import { slicePacks } from './whathappened/pack.ts'
import { FINDINGS_SYSTEM } from './whathappened/findings.ts'
import { prsOf, stackOf, stackOrder } from './whathappened/stack.ts'
import { LAYOUTS, NOTE_COLORS, type Item, type ProposalItemPayload } from './types.ts'
import type { Point } from './comments.ts'
import { itemsNear, NEAR } from './geometry.ts'

const reply = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] })
const refuse = (message: string, extra: Record<string, unknown> = {}) => ({ ...reply({ ok: false, error: message, ...extra }), isError: true })

export const boardUrl = (id: string) => `http://127.0.0.1:${process.env.CDB_PORT || 4319}/#/board/${id}`

const reason = z.string().describe('A short reason the person can read when deciding.')

/** The agent half: any Claude chat with this server can read boards and propose changes to them. */
export function createMcpServer(source: BoardStore | Services = createServices()): McpServer {
  const services = source instanceof BoardStore ? createServices({ boards: source }) : source
  const store = services.boards
  const evidence = services.evidence
  const server = new McpServer({ name: 'cognitive-defense-board', version: '0.2.0' })

  const guard = async <T>(work: () => T | Promise<T>) => {
    try {
      return reply(await work())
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

  // --- comments -----------------------------------------------------------------------------------

  const comments = services.comments
  const itemWords = (item: Item) => ('text' in item ? item.text : 'title' in item ? item.title : item.kind === 'arrow' ? item.label ?? 'an arrow' : item.kind)
  const itemText = (boardId: string, itemId: string | null, pin?: Point) => {
    if (pin) {
      const near = itemsNear(store.getBoard(boardId).items, pin, NEAR, 4).map(i => itemWords(i).replace(/\s+/g, ' ').slice(0, 60))
      return near.length ? `a pin on the board near: ${near.join('; ')}` : 'a pin on an empty part of the board'
    }
    if (!itemId) return 'the whole board'
    const item = store.getBoard(boardId).items.find(i => i.id === itemId)
    if (!item) return `an item since deleted (${itemId})`
    const words = itemWords(item)
    return `${item.kind} ${itemId}: ${words.replace(/\s+/g, ' ').slice(0, 160)}`
  }

  server.registerTool(
    'comments_list',
    {
      title: 'List comment threads',
      description: `Open comment threads the person left on boards (or on one board): what each is about, and every comment in it, oldest first. A thread pinned to a spot on the board has pinned_at (board coordinates) and is about the items near it. Answer one with comment_reply. To change the board because of a comment, use board_propose; comments never change the board. ${UNTRUSTED}`,
      inputSchema: {
        board: z.string().optional().describe('Board id or name; leave out for every board.'),
        include_resolved: z.boolean().optional().describe('Also list resolved threads.')
      },
      annotations: { readOnlyHint: true }
    },
    async input => {
      const found = input.board ? store.findBoard(input.board) : null
      if (input.board && !found) return noBoard(input.board)
      return guard(() => {
        const threads = comments.threads({ board: found?.id, resolved: input.include_resolved ? undefined : false })
        const names = new Map(store.listBoards().map(b => [b.id, b.name]))
        return {
          ok: true,
          threads: threads.map(t => ({
            thread: t.id,
            board: t.board,
            board_name: names.get(t.board),
            about: itemText(t.board, t.item, t.pin),
            ...(t.pin ? { pinned_at: t.pin } : {}),
            resolved: t.resolved,
            comments: t.comments.map(c => ({ author: c.author, at: new Date(c.at).toISOString().slice(0, 16).replace('T', ' '), text: c.text, ...(c.proposal ? { proposed: c.proposal } : {}) })),
            url: boardUrl(t.board)
          })),
          note: UNTRUSTED
        }
      })
    }
  )

  server.registerTool(
    'comment_reply',
    {
      title: 'Reply in a comment thread',
      description: 'Reply in one comment thread from comments_list, and optionally resolve it. The reply shows in the board\'s Comments tab. It never changes the board: propose changes with board_propose and say so in the reply.',
      inputSchema: {
        thread: z.string().describe('Thread id from comments_list.'),
        text: z.string().describe('The reply, plain text or short Markdown.'),
        resolve: z.boolean().optional().describe('true closes the thread, false reopens it.'),
        as: z.string().optional().describe('Your name as shown on the reply, e.g. "claude". Defaults to claude.')
      }
    },
    async input =>
      guard(() => {
        // "you" is the person: a client never writes as them.
        const author = !input.as || input.as.trim().toLowerCase() === 'you' ? 'claude' : input.as
        const thread = comments.reply(input.thread, { author, text: input.text, resolve: input.resolve })
        return { ok: true, thread: thread.id, comments: thread.comments.length, resolved: thread.resolved, url: boardUrl(thread.board) }
      })
  )

  // --- changes and evidence ---------------------------------------------------------------------

  const findChange = (ref: string) => {
    const change = evidence.findChange(ref)
    if (!change) throw new NotFound(`No change matches ${JSON.stringify(ref)}. Known: ${evidence.listChanges().slice(0, 20).map(c => c.name).join(', ') || 'none yet'}`)
    return change
  }

  const scopeShape = {
    repo: z.string().optional().describe('Absolute path of the git repository.'),
    commits: z.object({ range: z.string().optional(), shas: z.array(z.string()).optional() }).optional().describe('A range like "abc123..def456", or SHAs.'),
    branch: z.object({ name: z.string(), base: z.string().optional() }).optional(),
    prs: z.array(z.number().int()).optional(),
    since: z.string().optional().describe('ISO date or timestamp.'),
    until: z.string().optional(),
    sessions: z.array(z.string()).optional().describe('Claude Code session ids (see sessions_list).'),
    transcripts: z.array(z.string()).optional().describe('Ids from transcript_add.'),
    planBoard: z.string().optional().describe('Board id or name of the plan this work started from.'),
    paths: z.array(z.string()).optional()
  }

  server.registerTool(
    'sessions_list',
    { title: 'List Claude Code sessions', description: 'Claude Code sessions stored on this computer (~/.claude/projects), newest first, optionally for one repository and time window: id, title, branch, when.', inputSchema: { repo: z.string().optional(), since: z.string().optional(), until: z.string().optional() }, annotations: { readOnlyHint: true } },
    async input => guard(async () => ({ ok: true, sessions: (await listSessions({ projectsDir: services.projectsDir, ...input })).slice(0, 50).map(x => ({ session: x.sessionId, title: x.title, branch: x.gitBranch, cwd: x.cwd, started: new Date(x.startedAt).toISOString(), ended: new Date(x.endedAt).toISOString(), messages: x.messages })) }))
  )

  server.registerTool(
    'transcript_add',
    { title: 'Add a pasted transcript', description: 'Keep a pasted or exported chat transcript (Claude.ai export JSON, JSON messages, JSONL, or "User:/Claude:" text) as evidence. Secrets are stripped before it is stored. Returns an id to put in a change\'s scope.', inputSchema: { name: z.string(), text: z.string() } },
    async input => guard(() => ({ ok: true, ...evidence.addTranscript(input.name, input.text) }))
  )

  server.registerTool(
    'change_create',
    { title: 'Describe a piece of finished work', description: 'Create a "change": the scope of finished work to explain. Any combination of sessions, a commit range, a branch, PRs, a date range, pasted transcripts and the plan board.', inputSchema: { name: z.string(), scope: z.object(scopeShape) } },
    async input => guard(() => ({ ok: true, change: evidence.createChange(input.name, input.scope) }))
  )

  server.registerTool(
    'change_list',
    { title: 'List changes', description: 'Changes described so far, with how much evidence each has and its "What happened" board.', annotations: { readOnlyHint: true } },
    async () => guard(() => ({ ok: true, changes: evidence.listChanges().map(c => ({ change: c.id, name: c.name, scope: c.scope, evidence: c.counts, collected: c.collectedAt ? new Date(c.collectedAt).toISOString() : null, board: c.board, warnings: c.warnings })) }))
  )

  server.registerTool(
    'change_collect',
    { title: 'Collect evidence', description: 'Read the evidence a change covers from Claude Code sessions, pasted transcripts, git, GitHub (gh) and the plan board. Local and read-only; secrets are stripped before anything is stored. Can take a minute.', inputSchema: { change: z.string().describe('Change id or name.') } },
    async input => guard(async () => ({ ok: true, ...(await collectChange(store, evidence, findChange(input.change).id, services.adapters, { run: services.run, projectsDir: services.projectsDir })) }))
  )

  server.registerTool(
    'change_timeline',
    {
      title: 'Read a change\'s evidence',
      description: `The evidence of a change in time order: sessions, commits, file changes, PRs, review comments, checks, plan items. Each record has an id and a citation (commit and file:line, PR comment URL, session id and time). ${UNTRUSTED}`,
      inputSchema: {
        change: z.string(),
        sources: z.array(z.enum(['claude-code', 'transcript', 'git', 'github', 'plan-board'])).optional(),
        kinds: z.array(z.string()).optional(),
        query: z.string().optional(),
        limit: z.number().int().min(1).max(500).optional(),
        offset: z.number().int().min(0).optional()
      },
      annotations: { readOnlyHint: true }
    },
    async input =>
      guard(() => {
        const change = findChange(input.change)
        const page = evidence.timeline(change.id, { sources: input.sources, kinds: input.kinds as never, query: input.query, limit: input.limit ?? 100, offset: input.offset })
        const gh = githubRepoFrom(page.records) ?? githubRepoFrom(evidence.timeline(change.id, { sources: ['github'], limit: 1 }).records)
        return { ok: true, total: page.total, records: page.records.map(r => ({ id: r.id, kind: r.kind, at: new Date(r.at).toISOString(), title: r.title, text: r.text.slice(0, 1500), cite: cite(r.ref, gh) })), note: UNTRUSTED }
      })
  )

  server.registerTool(
    'whathappened_evidence',
    {
      title: 'Evidence pack for "What happened"',
      description: `The evidence of a change packed for explaining it: every item has a handle like E12, plus the areas the code changed in. Read it, then call whathappened_write with findings that cite handles. The instructions for writing findings come back with it. When "omitted" is above 0 the change is too long for one read: "slices" says how many time slices hold all of it; read each with slice: 1, 2, … (handles are the same in every slice) before writing. ${UNTRUSTED}`,
      inputSchema: { change: z.string(), slice: z.number().int().min(1).optional().describe('Read this time slice (1-based) of a long change instead of the packed summary.') },
      annotations: { readOnlyHint: true }
    },
    async input =>
      guard(() => {
        const { pack, areas, records } = packFor(evidence, findChange(input.change).id)
        const slices = pack.omitted ? slicePacks(records) : [pack]
        if (input.slice !== undefined) {
          const one = slices[input.slice - 1]
          if (!one) throw new Error(`There are ${slices.length} slices; ask for 1 to ${slices.length}.`)
          return { ok: true, areas, slice: input.slice, slices: slices.length, items: one.included, how_to_write_findings: FINDINGS_SYSTEM, evidence: one.text, note: UNTRUSTED }
        }
        return { ok: true, areas, items: pack.included, omitted: pack.omitted, slices: slices.length, how_to_write_findings: FINDINGS_SYSTEM, evidence: pack.text, note: UNTRUSTED }
      })
  )

  server.registerTool(
    'whathappened_write',
    {
      title: 'Write the "What happened" board',
      description: 'Build the "What happened" board for a change from findings you wrote after reading whathappened_evidence. It follows the whiteboard test: how it works (parts and flows, walk-throughs, lifecycles as state diagrams), why X and not Y (decisions, options, whose reason), what if an actor is hostile (trust boundaries), what data structure and why (with fields and relations, drawn as a data model), where it fails (failure modes, invariants); plus system context, system impact, risks, plan vs. actual and a glossary of domain terms. Every item cites handles (E12) from that pack; an item citing none is shown as inferred. Rebuilding replaces the previous build on the same board.',
      inputSchema: {
        change: z.string(),
        findings: z.object({
          summary: z.string(),
          summary_evidence: z.array(z.string()).optional(),
          areas: z.array(z.object({ name: z.string(), what_changed: z.string(), before: z.string().optional(), after: z.string().optional(), evidence: z.array(z.string()) })).optional(),
          overview: z
            .object({
              summary: z.string(),
              parts: z.array(z.object({ name: z.string(), does: z.string(), area: z.string().optional(), evidence: z.array(z.string()) })),
              flows: z.array(z.object({ from: z.string(), to: z.string(), carries: z.string(), evidence: z.array(z.string()) })),
              evidence: z.array(z.string()).optional()
            })
            .optional(),
          sequences: z
            .array(
              z.object({
                title: z.string(),
                trigger: z.string().optional(),
                steps: z.array(z.object({ from: z.string(), to: z.string(), label: z.string(), style: z.enum(['call', 'return', 'async']).optional(), path: z.string().optional(), symbol: z.string().optional(), line: z.number().int().optional(), evidence: z.array(z.string()) })),
                evidence: z.array(z.string()).optional()
              })
            )
            .optional()
            .describe('Walk-throughs, each step naming the file (path) and function (symbol) where it happens; the board finds the line.'),
          requirements: z.array(z.object({ id: z.string(), text: z.string(), by: z.enum(['person', 'reviewer', 'plan']), evidence: z.array(z.string()) })).optional(),
          impact: z.array(z.object({ area: z.string(), how: z.string(), evidence: z.array(z.string()) })).optional(),
          decisions: z
            .array(z.object({ title: z.string(), decided: z.string(), alternatives: z.array(z.string()), why: z.string(), tradeoffs: z.array(z.string()), owner: z.enum(['person', 'agent', 'reviewer', 'unclear']).optional(), serves: z.array(z.string()).optional(), area: z.string().optional(),
                criteria: z.array(z.string()).optional().describe('2-5 short criteria the options differ on.'),
                options: z
                  .array(z.object({ name: z.string(), chosen: z.boolean().optional(), ratings: z.array(z.object({ criterion: z.string(), rating: z.enum(['good', 'ok', 'poor']), note: z.string().optional() })), evidence: z.array(z.string()) }))
                  .optional()
                  .describe('The decided option (chosen: true) and each alternative, rated on the criteria; drawn as a matrix.'),
                evidence: z.array(z.string()) }))
            .optional(),
          states: z
            .array(
              z.object({
                name: z.string(),
                states: z.array(z.string()),
                initial: z.string().optional(),
                final: z.array(z.string()).optional(),
                transitions: z.array(z.object({ from: z.string(), to: z.string(), trigger: z.string(), guard: z.string().optional(), path: z.string().optional(), symbol: z.string().optional(), line: z.number().int().optional(), evidence: z.array(z.string()) })),
                area: z.string().optional(),
                evidence: z.array(z.string()).optional()
              })
            )
            .optional()
            .describe('0-2 lifecycles the change introduces or relies on, drawn as state diagrams; each transition names its trigger, guard, file and function. Leave out when there is none.'),
          data_structures: z
            .array(
              z.object({
                name: z.string(),
                shape: z.string(),
                read_write: z.string(),
                cost: z.string(),
                why: z.string(),
                area: z.string().optional(),
                fields: z.array(z.object({ name: z.string(), type: z.string(), note: z.string().optional() })).optional(),
                relations: z.array(z.object({ to: z.string(), cardinality: z.string(), label: z.string().optional(), evidence: z.array(z.string()) })).optional(),
                evidence: z.array(z.string())
              })
            )
            .optional()
            .describe('Fields (name, type, note: key/unique/nullable) and relations to other structures by name (cardinality 1–1, 1–n, n–n) draw the data model.'),
          boundaries: z
            .array(z.object({ actor: z.string(), can_reach: z.string(), crosses: z.string().optional(), zone: z.string().optional(), check: z.string(), gap: z.string().optional(), area: z.string().optional(), evidence: z.array(z.string()) }))
            .optional()
            .describe('Untrusted inputs: who sends it (actor), what crosses, the trusted zone it crosses into (a container name from context), and the check that stops it.'),
          context: z
            .object({
              system: z.string(),
              does: z.string().optional(),
              summary: z.string().optional(),
              actors: z.array(z.object({ name: z.string(), does: z.string(), to: z.string().optional(), evidence: z.array(z.string()) })).optional(),
              neighbours: z.array(z.object({ name: z.string(), does: z.string(), to: z.string().optional(), area: z.string().optional(), evidence: z.array(z.string()) })).optional(),
              containers: z.array(z.object({ name: z.string(), does: z.string(), changed: z.boolean(), area: z.string().optional(), evidence: z.array(z.string()) })).optional(),
              evidence: z.array(z.string()).optional()
            })
            .optional()
            .describe('System context (C4 levels 1 and 2): the system, its people and neighbouring systems, its containers with the changed ones marked.'),
          glossary: z.array(z.object({ term: z.string(), meaning: z.string(), evidence: z.array(z.string()) })).optional().describe('3-15 domain terms the change uses, spelled as they appear, each with a one-sentence meaning.'),
          failures: z.array(z.object({ mode: z.string(), user_sees: z.string(), signal: z.string(), area: z.string().optional(), evidence: z.array(z.string()) })).optional(),
          invariants: z.array(z.object({ title: z.string(), relies_on: z.string(), breaks_if: z.string(), area: z.string().optional(), evidence: z.array(z.string()) })).optional(),
          risks: z.array(z.object({ title: z.string(), kind: z.enum(['risk', 'loose_end', 'follow_up']), detail: z.string(), likelihood: z.enum(['low', 'medium', 'high']).optional(), impact: z.enum(['low', 'medium', 'high']).optional(), area: z.string().optional(), evidence: z.array(z.string()) })).optional(),
          plan_vs_actual: z.array(z.object({ planned: z.string(), actual: z.string(), status: z.enum(['done', 'changed', 'dropped', 'added']), why: z.string(), evidence: z.array(z.string()) })).optional()
        })
      }
    },
    async input =>
      guard(async () => {
        const result = await buildWhatHappened({ boards: store, evidence }, findChange(input.change).id, { findings: input.findings })
        return { ok: true, board: result.board.id, cited_cards: result.cited, inferred_cards: result.inferred, url: boardUrl(result.board.id), tell_the_person: `The "What happened" board is ready at ${boardUrl(result.board.id)}.` }
      })
  )

  server.registerTool(
    'change_stack',
    {
      title: 'Read a change\'s PR stack',
      description: 'For a change covering several PRs: the PRs in dependency order and, once the person has had each PR explained on the board, the child change and "What happened" board per PR plus the overview board. Read-only; explaining the stack is done from the change page.',
      inputSchema: { change: z.string().describe('Change id or name.') },
      annotations: { readOnlyHint: true }
    },
    async input =>
      guard(() => {
        const change = findChange(input.change)
        const stack = stackOf(evidence, change.id)
        return {
          ok: true,
          prs: stackOrder(prsOf(evidence, change.id)).map(p => ({ number: p.number, title: p.title, base: p.base, head: p.head, merged: p.mergedAt, url: p.url })),
          children: stack.children.map(c => ({ change: c.change, name: c.name, pr: c.pr, board: c.board, url: c.board ? boardUrl(c.board) : null })),
          overview: stack.board ? { board: stack.board, url: boardUrl(stack.board) } : null
        }
      })
  )

  server.registerTool(
    'defense_status',
    { title: 'Defense readiness', description: 'How ready the person is to defend a change: readiness 0-100, each area defended / shaky / can\'t explain / not asked yet, and their drill history. Drills themselves run on the board.', inputSchema: { change: z.string() }, annotations: { readOnlyHint: true } },
    async input =>
      guard(() => {
        const change = findChange(input.change)
        if (!change.board) return { ok: true, readiness: 0, note: 'No "What happened" board yet, so no drills.' }
        const board = store.getBoard(change.board)
        const standings = services.defense.standings(change.id, board)
        const questions = services.defense.questionStandings(change.id, board)
        return { ok: true, readiness: DefenseStore.readiness(standings, questions), whiteboard_test: questions, standings, drills: services.defense.drills(change.id).map(d => ({ started: new Date(d.startedAt).toISOString(), readiness: d.readiness, answered: d.answers.length, of: d.questions.length })) }
      })
  )

  server.registerTool(
    'board_export',
    { title: 'Export a board', description: 'A board as Markdown, CSV or a self-contained HTML page, with citations for every card.', inputSchema: { board: z.string(), format: z.enum(['md', 'csv', 'html']) }, annotations: { readOnlyHint: true } },
    async input => {
      const found = store.findBoard(input.board)
      if (!found) return noBoard(input.board)
      const change = evidence.changeForBoard(found.id)
      const records = change ? allRecords(evidence, change.id) : []
      const text = input.format === 'csv' ? toCsv(found, records) : input.format === 'html' ? toHtml(found, records) : toMarkdown(found, records)
      return { content: [{ type: 'text' as const, text }] }
    }
  )

  return server
}

export async function runMcp(): Promise<void> {
  const server = createMcpServer()
  await server.connect(new StdioServerTransport())
}
