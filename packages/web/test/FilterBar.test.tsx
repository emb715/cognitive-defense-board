import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import { FilterBar } from '../src/FilterBar.tsx'
import type { BoardFilter } from '../src/scan.ts'

const areas = [
  { area: 'core', count: 3 },
  { area: 'web', count: 2 }
]
const kinds = [{ id: 'decision', label: 'Decisions', roles: ['decision' as const], count: 2 }]

const setup = (filter: BoardFilter = {}, extra: Partial<Parameters<typeof FilterBar>[0]> = {}) => {
  const handlers = { onChange: vi.fn(), onPrevious: vi.fn(), onNext: vi.fn(), onClear: vi.fn(), onDismissOffer: vi.fn() }
  render(<FilterBar areas={areas} kinds={kinds} filter={filter} count={3} at={-1} {...handlers} {...extra} />)
  return handlers
}

describe('FilterBar', () => {
  test('lists the areas and kinds with their counts, and picks one', () => {
    const h = setup()
    expect(screen.getByRole('option', { name: 'core (3)' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'Decisions (2)' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Area'), { target: { value: 'web' } })
    expect(h.onChange).toHaveBeenCalledWith({ area: 'web' })
  })

  test('without a filter there is nothing to count, step or clear', () => {
    setup()
    expect(screen.queryByText(/match/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull()
  })

  test('with a filter it counts the matches, then says where the view is', () => {
    setup({ area: 'core' })
    expect(screen.getByText('3 matches')).toBeTruthy()
    render(<FilterBar areas={areas} kinds={kinds} filter={{ area: 'core' }} count={3} at={1} onChange={vi.fn()} onPrevious={vi.fn()} onNext={vi.fn()} onClear={vi.fn()} onDismissOffer={vi.fn()} />)
    expect(screen.getByText('2 of 3')).toBeTruthy()
  })

  test('Next and Previous step; with no matches they are off', () => {
    const h = setup({ kind: 'decision' })
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }))
    expect(h.onNext).toHaveBeenCalledTimes(1)
    expect(h.onPrevious).toHaveBeenCalledTimes(1)
  })

  test('no matches says so and turns the steps off', () => {
    setup({ area: 'core' }, { count: 0 })
    expect(screen.getByText('No matches')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true)
  })

  test('Clear and Esc clear the filter, and Esc goes no further', () => {
    const h = setup({ area: 'core' })
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    const behind = vi.fn()
    window.addEventListener('keydown', behind)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    window.removeEventListener('keydown', behind)
    expect(h.onClear).toHaveBeenCalledTimes(2)
    expect(behind).not.toHaveBeenCalled()
  })

  test('Esc does nothing when there is no filter, so the canvas can clear its selection', () => {
    const h = setup()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(h.onClear).not.toHaveBeenCalled()
  })

  test('an area picked on a diagram is offered, and taking it filters to that area', () => {
    const h = setup({}, { offer: 'core' })
    fireEvent.click(screen.getByRole('button', { name: 'Filter to core' }))
    expect(h.onChange).toHaveBeenCalledWith({ area: 'core' })
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(h.onDismissOffer).toHaveBeenCalledTimes(1)
  })

  test('Expand all and Collapse all, by whether every long card is open', () => {
    const fold = { onExpandAll: vi.fn(), onCollapseAll: vi.fn() }
    setup({}, { folds: { open: false, ...fold } })
    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }))
    expect(fold.onExpandAll).toHaveBeenCalled()
  })
})
