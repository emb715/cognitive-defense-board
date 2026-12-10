import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { Thread } from '../../core/src/comments.ts'
import type { Board, Item } from '../../core/src/types.ts'
import { anchorLabel, commentCounts, CommentsPanel } from '../src/comments.tsx'

const board: Board = {
  id: 'b1',
  name: 'Board',
  layout: 'free',
  createdAt: 0,
  updatedAt: 0,
  rev: 1,
  items: [
    { id: 'n1', kind: 'note', text: 'Login flow', color: 'yellow', x: 0, y: 0, w: 200, h: 120, z: 1, rev: 1 },
    { id: 'n2', kind: 'note', text: 'Database', color: 'yellow', x: 0, y: 0, w: 200, h: 120, z: 1, rev: 1 }
  ] as Item[]
}

const thread = (id: string, item: string | null, texts: Array<[string, string]>, extra: Partial<Thread> = {}): Thread => ({
  id,
  board: 'b1',
  item,
  resolved: false,
  at: 0,
  updatedAt: 0,
  comments: texts.map(([author, text], i) => ({ id: `${id}-${i}`, thread: id, author, text, at: i, redactions: 0 })),
  ...extra
})

function panel(threads: Thread[], focus: string | null = null, answering = new Set<string>()) {
  const handlers = { onFocus: vi.fn(), onComment: vi.fn(async () => true), onReply: vi.fn(async () => true), onResolve: vi.fn(), onShowSuggestions: vi.fn() }
  render(<CommentsPanel board={board} threads={threads} focus={focus} answering={answering} {...handlers} />)
  return handlers
}

afterEach(cleanup)

describe('comments', () => {
  test('counts open comments per item, and names what a thread is about', () => {
    const threads = [thread('t1', 'n1', [['you', 'a'], ['claude', 'b']]), thread('t2', 'n1', [['you', 'c']]), thread('t3', null, [['you', 'd']]), thread('t4', 'n2', [['you', 'e']], { resolved: true })]
    expect(commentCounts(threads)).toEqual({ n1: 3 })
    expect(anchorLabel(board, 'n1')).toBe('Login flow')
    expect(anchorLabel(board, null)).toBe('The whole board')
    expect(anchorLabel(board, 'gone')).toBe('A deleted item')
  })

  test('lists open threads, writes on the board, replies and resolves', async () => {
    const user = userEvent.setup()
    const handlers = panel([thread('t1', 'n1', [['you', 'Why cookies?'], ['claude', 'Because httpOnly.']], {}), thread('t2', 'n2', [['you', 'Which DB?']])])
    expect(screen.getByText('Why cookies?')).toBeTruthy()
    expect(screen.getByText('Claude')).toBeTruthy()

    await user.type(screen.getByLabelText('Comment on the board'), 'Overall order?')
    await user.click(screen.getByRole('button', { name: 'Comment' }))
    expect(handlers.onComment).toHaveBeenCalledWith(null, 'Overall order?')

    const first = screen.getByRole('region', { name: 'Thread on Login flow' })
    await user.type(within(first).getByLabelText('Reply'), '@claude and sessions?')
    await user.click(within(first).getByRole('button', { name: 'Reply' }))
    expect(handlers.onReply).toHaveBeenCalledWith('t1', '@claude and sessions?')
    await user.click(within(first).getByRole('button', { name: 'Resolve' }))
    expect(handlers.onResolve).toHaveBeenCalledWith('t1', true)
    await user.click(within(first).getByRole('button', { name: 'Login flow' }))
    expect(handlers.onFocus).toHaveBeenCalledWith('n1')
  })

  test('on one item: only its threads, comments go to it, and a way back to all', async () => {
    const user = userEvent.setup()
    const handlers = panel([thread('t1', 'n1', [['you', 'Why cookies?']]), thread('t2', 'n2', [['you', 'Which DB?']])], 'n2')
    expect(screen.queryByText('Why cookies?')).toBeNull()
    expect(screen.getByText('Which DB?')).toBeTruthy()
    await user.type(screen.getByLabelText('Comment on this item'), 'Postgres?')
    await user.click(screen.getByRole('button', { name: 'Comment' }))
    expect(handlers.onComment).toHaveBeenCalledWith('n2', 'Postgres?')
    await user.click(screen.getByRole('button', { name: 'All threads' }))
    expect(handlers.onFocus).toHaveBeenCalledWith(null)
  })

  test('shows an agent at work and links its suggested changes', async () => {
    const user = userEvent.setup()
    const reply = thread('t1', 'n1', [['you', '@claude add a note'], ['claude', 'Suggested one.']])
    reply.comments[1]!.proposal = 'p1'
    const handlers = panel([reply], null, new Set(['t1']))
    expect(screen.getByRole('status').textContent).toMatch(/Claude is answering/)
    await user.click(screen.getByRole('button', { name: 'See the suggested changes' }))
    expect(handlers.onShowSuggestions).toHaveBeenCalled()
  })

  test('says when there is nothing open', () => {
    panel([thread('t1', 'n1', [['you', 'old']], { resolved: true })])
    expect(screen.getByText('No open threads.')).toBeTruthy()
  })
})
