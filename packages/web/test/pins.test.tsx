import { ReactFlowProvider } from '@xyflow/react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import type { Thread } from '../../core/src/comments.ts'
import type { Item } from '../../core/src/types.ts'
import type { BoardView } from '../src/api.ts'
import { Canvas } from '../src/Canvas.tsx'
import { CommentsPanel } from '../src/comments.tsx'

beforeAll(() => {
  // The canvas library measures its pane; jsdom has no layout.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

afterEach(cleanup)

const secret = { id: 'n1', kind: 'note', text: 'The answer is a session cookie', color: 'yellow', x: 0, y: 0, w: 200, h: 120, z: 1, rev: 1 } as Item

const pinThread = (id: string, at: { x: number; y: number }, texts: string[], extra: Partial<Thread> = {}): Thread => ({
  id,
  board: 'b1',
  item: null,
  pin: at,
  resolved: false,
  at: 0,
  updatedAt: 0,
  comments: texts.map((text, i) => ({ id: `${id}-${i}`, thread: id, author: 'you', text, at: i, redactions: 0 })),
  ...extra
})

function canvas(threads: Thread[] = [], extra: { closedBook?: boolean; items?: Item[] } = {}) {
  const view: BoardView = {
    board: { id: 'b1', name: 'Scratch', layout: 'free', createdAt: 0, updatedAt: 0, rev: 1, items: extra.items ?? [secret] },
    history: { canUndo: false, canRedo: false },
    proposals: [],
    comments: threads
  }
  const handlers = {
    onComments: vi.fn(),
    onPin: vi.fn(async (_at: { x: number; y: number }, _text: string) => true),
    onOpenPin: vi.fn(),
    onMovePin: vi.fn()
  }
  const r = render(
    <ReactFlowProvider>
      <Canvas
        view={view} apply={vi.fn(async () => ({ ids: [] }))} onUndo={vi.fn()} onRedo={vi.fn()} toast={vi.fn()} citations={{}} busy={new Set()} closedBook={extra.closedBook ?? false} standings={false}
        onHand={vi.fn()} onAsk={vi.fn()} openCitation={vi.fn()} touring={false} onTourEnd={vi.fn()} comments={{}} {...handlers}
      />
    </ReactFlowProvider>
  )
  return { ...r, handlers }
}

describe('the Comment tool', () => {
  test('C or the toolbar button turns it on; a click on empty canvas drops a pin and writes its first comment', async () => {
    const user = userEvent.setup()
    const { container, handlers } = canvas()
    const button = screen.getByRole('button', { name: 'Comment' })
    expect(button.getAttribute('aria-pressed')).toBe('false')
    fireEvent.keyDown(window, { key: 'c' })
    expect(button.getAttribute('aria-pressed')).toBe('true')
    expect(container.querySelector('.canvas')!.getAttribute('data-tool')).toBe('comment')

    fireEvent.click(container.querySelector('.react-flow__pane')!, { clientX: 340, clientY: 220 })
    const draft = screen.getByRole('dialog', { name: 'New comment pin' })
    const box = within(draft).getByLabelText('Comment here')
    expect(document.activeElement).toBe(box)
    await user.type(box, 'Why nothing here? @claude')
    await user.click(within(draft).getByRole('button', { name: 'Comment' }))
    expect(handlers.onPin).toHaveBeenCalledTimes(1)
    const [at, text] = handlers.onPin.mock.calls[0]!
    expect(text).toBe('Why nothing here? @claude')
    expect(Number.isFinite(at.x) && Number.isFinite(at.y)).toBe(true)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New comment pin' })).toBeNull())
    // The tool stays on for the next comment.
    expect(button.getAttribute('aria-pressed')).toBe('true')
  })

  test('Esc cancels the pin being written, then leaves the tool', async () => {
    const user = userEvent.setup()
    const { container, handlers } = canvas()
    await user.click(screen.getByRole('button', { name: 'Comment' }))
    fireEvent.click(container.querySelector('.react-flow__pane')!, { clientX: 10, clientY: 10 })
    await user.type(screen.getByLabelText('Comment here'), 'never mind')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'New comment pin' })).toBeNull()
    expect(handlers.onPin).not.toHaveBeenCalled()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.getByRole('button', { name: 'Comment' }).getAttribute('aria-pressed')).toBe('false')
    // Off, a click on the canvas drops nothing.
    fireEvent.click(container.querySelector('.react-flow__pane')!, { clientX: 10, clientY: 10 })
    expect(screen.queryByRole('dialog', { name: 'New comment pin' })).toBeNull()
  })

  test('a click on an item opens a thread on that item instead', async () => {
    const { container, handlers } = canvas()
    fireEvent.keyDown(window, { key: 'c' })
    const node = await waitFor(() => {
      const found = container.querySelector('.react-flow__node[data-id="n1"]')
      expect(found).not.toBeNull()
      return found!
    })
    fireEvent.click(node)
    expect(handlers.onComments).toHaveBeenCalledWith('n1')
    expect(screen.queryByRole('dialog', { name: 'New comment pin' })).toBeNull()
  })
})

describe('comment pins on the board', () => {
  test('show their comment count; a click opens the thread, a drag moves the pin', () => {
    const { handlers } = canvas([pinThread('p1', { x: 100, y: 50 }, ['one', 'two']), pinThread('p2', { x: 0, y: 0 }, ['gone'], { resolved: true })])
    const pins = screen.getAllByRole('button', { name: /^Comment pin/ })
    // Resolved pins are not drawn.
    expect(pins).toHaveLength(1)
    const pin = pins[0]!
    expect(pin.textContent).toBe('2')
    fireEvent.click(pin)
    expect(handlers.onOpenPin).toHaveBeenCalledWith('p1')

    fireEvent.pointerDown(pin, { button: 0, pointerId: 1, clientX: 100, clientY: 50 })
    fireEvent.pointerMove(pin, { pointerId: 1, clientX: 160, clientY: 90 })
    fireEvent.pointerUp(pin, { pointerId: 1, clientX: 160, clientY: 90 })
    // The click that ends a drag does not open the thread.
    fireEvent.click(pin)
    expect(handlers.onOpenPin).toHaveBeenCalledTimes(1)
    expect(handlers.onMovePin).toHaveBeenCalledWith('p1', { x: 160, y: 90 })
  })

  test('stay visible in test mode without giving away any card text', () => {
    const { container } = canvas([pinThread('p1', { x: 10, y: 10 }, ['what is this?'])], { closedBook: true })
    const layer = container.querySelector('.pin-layer')!
    expect(within(layer as HTMLElement).getByRole('button', { name: /^Comment pin/ })).toBeTruthy()
    expect(layer.textContent).not.toContain('session cookie')
    expect(layer.innerHTML).not.toContain('session cookie')
  })
})

describe('a pinned thread in the Comments tab', () => {
  test('says it is pinned, goes to it, and is marked when opened from its pin', async () => {
    const user = userEvent.setup()
    const onGoToPin = vi.fn()
    const board = { id: 'b1', name: 'Scratch', layout: 'free' as const, createdAt: 0, updatedAt: 0, rev: 1, items: [secret] }
    render(
      <CommentsPanel
        board={board}
        threads={[pinThread('p1', { x: 5, y: 5 }, ['Is this the right place?'])]}
        focus={null}
        answering={new Set()}
        onFocus={vi.fn()}
        onComment={vi.fn(async () => true)}
        onReply={vi.fn(async () => true)}
        onResolve={vi.fn()}
        onShowSuggestions={vi.fn()}
        highlight="p1"
        onGoToPin={onGoToPin}
      />
    )
    const thread = screen.getByRole('region', { name: 'Thread on Pinned on the board' })
    expect(thread.hasAttribute('data-highlight')).toBe(true)
    expect(within(thread).getByText('Pinned on the board')).toBeTruthy()
    await user.click(within(thread).getByRole('button', { name: 'Go to it' }))
    expect(onGoToPin).toHaveBeenCalledWith('p1')
  })
})
