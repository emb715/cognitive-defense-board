import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import type { Board, Item, Proposal, ProposalItem } from '../../core/src/types.ts'
import { AskDialog, PlanDialog, ProposalsPanel } from '../src/Panels.tsx'

const board: Board = {
  id: 'b1',
  name: 'Board',
  layout: 'free',
  createdAt: 0,
  updatedAt: 0,
  rev: 1,
  items: [
    { id: 'n1', kind: 'note', text: 'Login flow', color: 'yellow', x: 0, y: 0, w: 200, h: 120, z: 1, rev: 1 },
    { id: 'g1', kind: 'group', title: 'Auth', x: 0, y: 0, w: 400, h: 400, z: -1, rev: 1 }
  ] as Item[]
}

const item = (id: string, payload: ProposalItem['payload'], state: ProposalItem['state'] = 'pending'): ProposalItem => ({ id, proposal: 'p1', payload, reason: `because ${id}`, state })
const proposal = (items: ProposalItem[]): Proposal => ({ id: 'p1', board: 'b1', from: 'claude', summary: 'Tidy the board', at: 0, items })

function panel(items: ProposalItem[]) {
  const handlers = { onAccept: vi.fn(), onSkip: vi.fn(), onTakeBack: vi.fn(), onAcceptAll: vi.fn() }
  render(<ProposalsPanel board={board} proposals={[proposal(items)]} {...handlers} />)
  return handlers
}

describe('ProposalsPanel', () => {
  test('says when there is nothing to review', () => {
    render(<ProposalsPanel board={board} proposals={[]} onAccept={vi.fn()} onSkip={vi.fn()} onTakeBack={vi.fn()} onAcceptAll={vi.fn()} />)
    expect(screen.getByText('Nothing to review.')).toBeTruthy()
  })

  test('shows pending and accepted items with their reasons, and hides skipped ones', () => {
    panel([item('a', { kind: 'note', text: 'Write tests' }), item('b', { kind: 'note', text: 'Done one' }, 'accepted'), item('c', { kind: 'note', text: 'Nope' }, 'skipped')])
    expect(screen.getByText('Tidy the board')).toBeTruthy()
    expect(screen.getByText('New note: Write tests')).toBeTruthy()
    expect(screen.getByText('Why: because a')).toBeTruthy()
    expect(screen.getByText('New note: Done one')).toBeTruthy()
    expect(screen.queryByText('New note: Nope')).toBeNull()
  })

  test('calls back Accept, Skip and Take back with the item id', async () => {
    const user = userEvent.setup()
    const handlers = panel([item('a', { kind: 'note', text: 'Pending one' }), item('b', { kind: 'note', text: 'Accepted one' }, 'accepted')])
    const pending = screen.getByText('New note: Pending one').closest('.proposal') as HTMLElement
    const accepted = screen.getByText('New note: Accepted one').closest('.proposal') as HTMLElement
    await user.click(within(pending).getByRole('button', { name: 'Accept' }))
    await user.click(within(pending).getByRole('button', { name: 'Skip' }))
    await user.click(within(accepted).getByRole('button', { name: 'Take back' }))
    expect(handlers.onAccept).toHaveBeenCalledWith('a')
    expect(handlers.onSkip).toHaveBeenCalledWith('a')
    expect(handlers.onTakeBack).toHaveBeenCalledWith('b')
    expect(within(accepted).queryByRole('button', { name: 'Accept' })).toBeNull()
  })

  test('offers Accept all only with two or more pending items', async () => {
    const user = userEvent.setup()
    const one = panel([item('a', { kind: 'note', text: 'x' }), item('b', { kind: 'note', text: 'y' }, 'accepted')])
    expect(screen.queryByRole('button', { name: 'Accept all' })).toBeNull()
    expect(one.onAcceptAll).not.toHaveBeenCalled()
    cleanup()
    const two = panel([item('a', { kind: 'note', text: 'x' }), item('b', { kind: 'note', text: 'y' })])
    await user.click(screen.getByRole('button', { name: 'Accept all' }))
    expect(two.onAcceptAll).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' }))
  })

  test('describes each kind of item', () => {
    panel([
      item('a', { kind: 'action', text: 'Ship it', owner: 'sam', due: 'Friday' }),
      item('b', { kind: 'action', text: 'Plain' }),
      item('c', { kind: 'group', title: 'Login', notes: ['n1', 'g1'] }),
      item('d', { kind: 'result', note: 'n1', title: 'Found it', body: 'x'.repeat(300) })
    ])
    expect(screen.getByText('New action item: Ship it')).toBeTruthy()
    expect(screen.getByText('@sam · due Friday')).toBeTruthy()
    const plain = screen.getByText('New action item: Plain').closest('.proposal') as HTMLElement
    expect(plain.querySelector('.proposal-detail')).toBeNull()
    expect(screen.getByText('Group 2 items as "Login"')).toBeTruthy()
    expect(screen.getByText('Login flow · Auth')).toBeTruthy()
    expect(screen.getByText('Result for "Login flow": Found it')).toBeTruthy()
    expect(screen.getByText('x'.repeat(280) + '…')).toBeTruthy()
  })

  test('marks a target that is no longer on the board as (gone)', () => {
    panel([item('a', { kind: 'result', note: 'missing', title: 'Late', body: 'short' }), item('b', { kind: 'group', title: 'G', notes: ['n1', 'missing'] })])
    expect(screen.getByText('Result for "(gone)": Late')).toBeTruthy()
    expect(screen.getByText('Login flow · (gone)')).toBeTruthy()
  })
})

const dialogOf = (title: string) => screen.getByRole('heading', { name: title, hidden: true }).closest('dialog')!

describe('AskDialog', () => {
  test('opens and closes with `open`', () => {
    const props = { count: 2, onClose: vi.fn(), onAsk: vi.fn() }
    const { rerender } = render(<AskDialog open={false} {...props} />)
    expect(dialogOf('Ask about this').open).toBe(false)
    rerender(<AskDialog open {...props} />)
    expect(dialogOf('Ask about this').open).toBe(true)
    expect(screen.getByText(/About the 2 items you selected\./)).toBeTruthy()
    rerender(<AskDialog open={false} {...props} />)
    expect(dialogOf('Ask about this').open).toBe(false)
  })

  test('asks the trimmed question, and only when there is one', async () => {
    const user = userEvent.setup()
    const onAsk = vi.fn()
    const onClose = vi.fn()
    render(<AskDialog open count={0} onClose={onClose} onAsk={onAsk} />)
    expect(screen.getByText(/About the whole board\./)).toBeTruthy()
    const ask = screen.getByRole('button', { name: 'Ask' }) as HTMLButtonElement
    expect(ask.disabled).toBe(true)
    await user.type(screen.getByLabelText('Question'), '   ')
    expect(ask.disabled).toBe(true)
    await user.type(screen.getByLabelText('Question'), 'Why this? ')
    expect(ask.disabled).toBe(false)
    await user.click(ask)
    expect(onAsk).toHaveBeenCalledWith('Why this?')
    expect((screen.getByLabelText('Question') as HTMLTextAreaElement).value).toBe('')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).toHaveBeenCalled()
  })
})

describe('PlanDialog', () => {
  test('opens and closes with `open`', () => {
    const props = { onClose: vi.fn(), onSubmit: vi.fn() }
    const { rerender } = render(<PlanDialog open={false} {...props} />)
    expect(dialogOf('New board from a plan').open).toBe(false)
    rerender(<PlanDialog open {...props} />)
    expect(dialogOf('New board from a plan').open).toBe(true)
    rerender(<PlanDialog open={false} {...props} />)
    expect(dialogOf('New board from a plan').open).toBe(false)
  })

  test('submits the description and chosen layout, disabled while empty', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn(async () => undefined)
    render(<PlanDialog open onClose={vi.fn()} onSubmit={onSubmit} />)
    const go = screen.getByRole('button', { name: 'Lay it out' }) as HTMLButtonElement
    expect(go.disabled).toBe(true)
    await user.type(screen.getByLabelText('Plan description'), 'Migrate auth')
    await user.click(screen.getByLabelText('Columns'))
    await user.click(go)
    expect(onSubmit).toHaveBeenCalledWith('Migrate auth', 'columns', expect.any(AbortSignal))
    expect((screen.getByLabelText('Plan description') as HTMLTextAreaElement).value).toBe('')
  })

  test('leaves the layout to Claude by default, and shows a failure', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn(async () => {
      throw new Error('model unavailable')
    })
    render(<PlanDialog open onClose={vi.fn()} onSubmit={onSubmit} />)
    await user.type(screen.getByLabelText('Plan description'), 'A plan')
    await user.click(screen.getByRole('button', { name: 'Lay it out' }))
    expect(onSubmit).toHaveBeenCalledWith('A plan', undefined, expect.any(AbortSignal))
    expect(await screen.findByText('model unavailable')).toBeTruthy()
  })

  test('Stop aborts a running layout and closes', async () => {
    const user = userEvent.setup()
    let signal: AbortSignal | undefined
    const onSubmit = vi.fn((_d: string, _l: unknown, s: AbortSignal) => {
      signal = s
      return new Promise<void>((_, reject) => s.addEventListener('abort', () => reject(new Error('aborted'))))
    })
    const onClose = vi.fn()
    render(<PlanDialog open onClose={onClose} onSubmit={onSubmit} />)
    await user.type(screen.getByLabelText('Plan description'), 'Slow plan')
    await user.click(screen.getByRole('button', { name: 'Lay it out' }))
    await user.click(await screen.findByRole('button', { name: 'Stop' }))
    expect(signal?.aborted).toBe(true)
    expect(onClose).toHaveBeenCalled()
    expect(screen.queryByText('aborted')).toBeNull()
  })
})
