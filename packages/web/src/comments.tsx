import { useState, type FormEvent, type KeyboardEvent } from 'react'
import type { Board } from '../../core/src/types.ts'
import type { Thread } from './api.ts'

/** What a thread is about, in the board's own words. */
export function anchorLabel(board: Board, item: string | null): string {
  if (!item) return 'The whole board'
  const found = board.items.find(i => i.id === item)
  if (!found) return 'A deleted item'
  const words = 'text' in found ? found.text : 'title' in found ? found.title : found.kind === 'arrow' ? found.label || 'An arrow' : found.kind
  return words.length > 70 ? `${words.slice(0, 69)}…` : words || 'An untitled item'
}

/** Open comments per item, for the badges on the board. */
export function commentCounts(threads: Thread[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const t of threads) if (t.item && !t.resolved) counts[t.item] = (counts[t.item] ?? 0) + t.comments.length
  return counts
}

const who = (author: string) => (author === 'you' ? 'You' : author === 'claude' ? 'Claude' : author)
const when = (at: number) => new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

/** A text box that sends on Cmd/Ctrl+Enter. Resolves true when the text was kept. */
function Composer({ label, placeholder, action, onSend }: { label: string; placeholder: string; action: string; onSend: (text: string) => Promise<boolean> }) {
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const send = async (event?: FormEvent) => {
    event?.preventDefault()
    if (!text.trim() || sending) return
    setSending(true)
    if (await onSend(text.trim())) setText('')
    setSending(false)
  }
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) void send()
  }
  return (
    <form className="comment-composer" onSubmit={send}>
      <textarea className="field" value={text} onChange={e => setText(e.target.value)} onKeyDown={onKey} placeholder={placeholder} aria-label={label} rows={2} disabled={sending} />
      <button type="submit" className="btn" data-size="sm" data-variant="primary" disabled={!text.trim() || sending}>
        {action}
      </button>
    </form>
  )
}

/**
 * The Comments tab: open threads on the board, or on one item when one is picked. Write, reply,
 * resolve. Mentioning @claude asks an agent to answer in the thread; changes it suggests wait in
 * Suggestions like any other.
 */
export function CommentsPanel({
  board,
  threads,
  focus,
  answering,
  onFocus,
  onComment,
  onReply,
  onResolve,
  onShowSuggestions
}: {
  board: Board
  threads: Thread[]
  /** Show only this item's threads and comment on it; null for every thread and the board. */
  focus: string | null
  /** Threads an agent is answering right now. */
  answering: Set<string>
  onFocus: (item: string | null) => void
  onComment: (item: string | null, text: string) => Promise<boolean>
  onReply: (thread: string, text: string) => Promise<boolean>
  onResolve: (thread: string, resolved: boolean) => void
  onShowSuggestions: () => void
}) {
  const shown = threads.filter(t => !t.resolved && (focus === null || t.item === focus))
  return (
    <aside className="panel" aria-label="Comments">
      <h2>Comments</h2>
      <p className="panel-note">Mention @claude to have an agent answer in the thread. It never edits the board: changes it suggests wait in Suggestions.</p>
      {focus !== null && (
        <div className="comment-focus">
          <span>On: {anchorLabel(board, focus)}</span>
          <button className="btn" data-size="sm" data-variant="quiet" onClick={() => onFocus(null)}>
            All threads
          </button>
        </div>
      )}
      <Composer
        key={focus ?? 'board'}
        label={focus ? 'Comment on this item' : 'Comment on the board'}
        placeholder={focus ? 'Comment on this item… (@claude to ask)' : 'Comment on the whole board… (@claude to ask)'}
        action="Comment"
        onSend={text => onComment(focus, text)}
      />
      {shown.length === 0 && <p className="panel-note">{focus ? 'No open threads on this item.' : 'No open threads.'}</p>}
      {shown.map(thread => (
        <section key={thread.id} className="thread" aria-label={`Thread on ${anchorLabel(board, thread.item)}`}>
          <div className="thread-head">
            {thread.item && focus === null ? (
              <button className="thread-anchor" onClick={() => onFocus(thread.item)} title="Show this item's threads">
                {anchorLabel(board, thread.item)}
              </button>
            ) : (
              <span className="thread-anchor">{anchorLabel(board, thread.item)}</span>
            )}
            <button className="btn" data-size="sm" data-variant="quiet" onClick={() => onResolve(thread.id, true)}>
              Resolve
            </button>
          </div>
          {thread.comments.map(comment => (
            <div key={comment.id} className="comment" data-author={comment.author === 'you' ? 'you' : 'agent'}>
              <div className="comment-meta">
                <strong>{who(comment.author)}</strong> <span>{when(comment.at)}</span>
                {comment.redactions > 0 && <span title="Secrets were stripped from this comment"> · {comment.redactions} secret{comment.redactions === 1 ? '' : 's'} hidden</span>}
              </div>
              <div className="comment-text">{comment.text}</div>
              {comment.proposal && (
                <button className="btn" data-size="sm" onClick={onShowSuggestions}>
                  See the suggested changes
                </button>
              )}
            </div>
          ))}
          {answering.has(thread.id) && <p className="panel-note" role="status">Claude is answering…</p>}
          <Composer label="Reply" placeholder="Reply… (@claude to ask)" action="Reply" onSend={text => onReply(thread.id, text)} />
        </section>
      ))}
    </aside>
  )
}
