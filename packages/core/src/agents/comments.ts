import type { CommentStore, Thread } from '../comments.ts'
import { UNTRUSTED } from '../describe.ts'
import { clean, InvalidChange } from '../sanitize.ts'
import type { Item, ProposalItemPayload } from '../types.ts'
import { itemsNear } from '../geometry.ts'
import { workspaceFor, type Deps } from './ops.ts'

const textOf = (item: Item) => ('text' in item ? item.text : 'title' in item ? `${item.title}${'body' in item ? `\n${item.body}` : ''}` : item.kind === 'arrow' ? item.label ?? '' : '')

const SYSTEM = (workspace: string) => `You answer a comment thread on the person's whiteboard, which explains a piece of work. Answer the latest question in the thread directly, with sources. ${workspace} You cannot change files, run commands, or edit the board; do not try.

Reply in plain text or short Markdown, under 250 words. Refer to board items by their words, never by their ids (like i_abc123): the person never sees ids. Cite file paths with line numbers or URLs for what you rely on.

Only when the board itself should change (a missing note, a next step, a correction to a card), end your reply with ONE fenced json block of suggestions. They wait for the person to accept or skip; nothing changes until they do. Here ids are needed:
\`\`\`json
{"summary": "one line", "changes": [
  {"kind": "note", "text": "under 280 characters", "group": "optional id of a group", "reason": "one sentence"},
  {"kind": "action", "text": "a concrete next step", "owner": "optional", "reason": "..."},
  {"kind": "result", "note": "id of the item this answers or corrects", "title": "a few words", "body": "the text", "reason": "..."},
  {"kind": "group", "title": "short", "notes": ["ids of two or more existing items"], "reason": "..."}
]}
\`\`\`
Leave the block out when an answer is enough.
${UNTRUSTED}`

/** The answer, and the suggestions block if the agent wrote one. */
export function splitReply(text: string): { answer: string; suggestions?: { summary: string; changes: Array<ProposalItemPayload & { reason: string }> } } {
  const fence = /```json\s*([\s\S]*?)```\s*$/i.exec(text.trim())
  if (!fence) return { answer: text.trim() }
  const answer = text.trim().slice(0, fence.index).trim()
  try {
    const raw = JSON.parse(fence[1]!) as { summary?: unknown; changes?: unknown }
    const changes = Array.isArray(raw.changes) ? (raw.changes.filter(c => c && typeof c === 'object') as Array<ProposalItemPayload & { reason: string }>) : []
    return { answer, suggestions: changes.length ? { summary: clean(raw.summary, 300) || 'Suggested in a comment', changes } : undefined }
  } catch {
    return { answer }
  }
}

function threadText(thread: Thread): string {
  return thread.comments.map(c => `${c.author === 'you' ? 'Person' : c.author}: ${c.text}`).join('\n\n')
}

/**
 * An agent reads a thread, the item it is about with its evidence, and the code when the board
 * explains a change; then replies in the thread. Board changes it wants become a proposal from
 * 'comment' that the reply links to, never an edit.
 */
export async function answerThread(deps: Deps & { comments: CommentStore }, threadId: string, options: { signal?: AbortSignal; onActivity?: (detail: string) => void } = {}) {
  const thread = deps.comments.thread(threadId)
  const board = deps.boards.getBoard(thread.board)
  const item = thread.item ? board.items.find(i => i.id === thread.item) : undefined
  const evidenceIds = item && (item.kind === 'card' || item.kind === 'arrow') ? (item.evidence ?? []).slice(0, 30) : []
  const records = deps.evidence.records(evidenceIds)
  // A pin is about the spot it sits on: the items whose boxes are close to it, nearest first.
  // On a board zoomed far out, a pin that looks right beside a card can be far from it in board
  // units; with nothing within reach, the closest few items are still what the pin points at.
  const close = thread.pin ? itemsNear(board.items, thread.pin) : []
  const pinned = thread.pin && !close.length ? itemsNear(board.items, thread.pin, Infinity, 3) : close
  const nearby = item
    ? board.items.filter(i => i.id !== item.id && i.kind !== 'stroke' && ((i.kind === 'arrow' && (i.from === item.id || i.to === item.id)) || ('group' in i && i.group && 'group' in item && i.group === item.group) || (i.kind === 'card' && i.for === item.id)))
    : thread.pin
      ? pinned
      : board.items.filter(i => i.kind === 'group' || i.kind === 'card').slice(0, 40)
  const about = item
    ? `The thread is about this item (id ${item.id}, a ${item.kind}):\n<<<ITEM\n${textOf(item).slice(0, 4000)}\nITEM>>>`
    : thread.item
      ? 'The thread was about an item that has since been deleted.'
      : thread.pin
        ? pinned.length
          ? close.length
            ? 'The thread is pinned to a spot on the board; the items listed below sit nearest to it, closest first. It is most likely about them.'
            : 'The thread is pinned to an open spot on the board, a little away from the items; the items listed below are the closest to it, closest first, and it is most likely about them.'
          : 'The thread is pinned to an empty board.'
        : 'The thread is about the whole board.'
  const { cwd, note: workspace } = await workspaceFor(deps, board.id)
  const result = await deps.agents.run({
    system: SYSTEM(workspace),
    cwd,
    signal: options.signal,
    onActivity: a => options.onActivity?.(`${a.tool} ${a.detail}`),
    prompt: [
      `Board: ${board.name}`,
      about,
      nearby.length ? `${thread.pin ? 'Near the pin' : 'Around it'}:\n<<<NEARBY\n${nearby.map(i => `[${i.id}] (${i.kind === 'group' ? 'section, titled' : i.kind}) ${textOf(i).replace(/\s+/g, ' ').slice(0, 300)}`).join('\n').slice(0, 8000)}\nNEARBY>>>` : '',
      records.length ? `Evidence behind it:\n<<<EVIDENCE\n${records.map(r => `- ${r.title}: ${r.text.slice(0, 600)}`).join('\n')}\nEVIDENCE>>>` : '',
      `The thread so far, oldest first:\n<<<THREAD\n${threadText(thread).slice(-8000)}\nTHREAD>>>`
    ]
      .filter(Boolean)
      .join('\n\n')
  })
  const { answer, suggestions } = splitReply(result.text)
  let proposal: string | undefined
  let note = ''
  if (suggestions) {
    try {
      proposal = deps.boards.propose(board.id, { from: 'comment', summary: suggestions.summary, items: suggestions.changes }).id
      note = `\n\nI suggested ${suggestions.changes.length === 1 ? 'a change' : `${suggestions.changes.length} changes`} to the board; they wait in Suggestions for you to accept or skip.`
    } catch (error) {
      if (!(error instanceof InvalidChange)) throw error
      note = `\n\n(I meant to suggest a change to the board, but it did not fit: ${error.message}.)`
    }
  }
  const sources = result.sources.length ? `\n\nSources:\n${result.sources.slice(0, 6).map(s => `- ${s}`).join('\n')}` : ''
  return deps.comments.reply(threadId, { author: 'claude', text: `${answer || 'I could not find an answer.'}${sources}${note}`, proposal })
}
