import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import { TourBar } from '../src/TourBar.tsx'

const setup = (index = 1) => {
  const handlers = { onPrevious: vi.fn(), onNext: vi.fn(), onExit: vi.fn() }
  render(<TourBar title="How it works" index={index} count={14} {...handlers} />)
  return handlers
}

describe('TourBar', () => {
  test('shows the stop and where it is on the tour', () => {
    setup(2)
    expect(screen.getByText('How it works')).toBeTruthy()
    expect(screen.getByText('3 of 14')).toBeTruthy()
  })

  test('arrow keys and Space move, Esc exits', () => {
    const h = setup()
    // Keys pressed on the page, not on a button.
    for (const key of ['ArrowRight', 'ArrowDown', 'PageDown', ' ']) fireEvent.keyDown(document.body, { key })
    expect(h.onNext).toHaveBeenCalledTimes(4)
    for (const key of ['ArrowLeft', 'ArrowUp', 'PageUp']) fireEvent.keyDown(document.body, { key })
    fireEvent.keyDown(document.body, { key: ' ', shiftKey: true })
    expect(h.onPrevious).toHaveBeenCalledTimes(4)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(h.onExit).toHaveBeenCalledTimes(1)
  })

  test('a handled key goes no further, so the canvas does not act on it too', () => {
    setup()
    const behind = vi.fn()
    window.addEventListener('keydown', behind)
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    document.body.dispatchEvent(event)
    window.removeEventListener('keydown', behind)
    expect(behind).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(true)
  })

  test('leaves typing, shortcuts and other keys alone', () => {
    const h = setup()
    const input = document.body.appendChild(document.createElement('input'))
    fireEvent.keyDown(input, { key: 'ArrowRight' })
    fireEvent.keyDown(document.body, { key: 'ArrowRight', metaKey: true })
    fireEvent.keyDown(document.body, { key: 'n' })
    input.remove()
    expect(h.onNext).not.toHaveBeenCalled()
  })

  test('Next takes focus, and Space on a focused button is left to the button', () => {
    const h = setup()
    const next = screen.getByRole('button', { name: 'Next' })
    expect(document.activeElement).toBe(next)
    fireEvent.keyDown(next, { key: ' ' })
    expect(h.onNext).not.toHaveBeenCalled()
    fireEvent.click(next)
    expect(h.onNext).toHaveBeenCalledTimes(1)
  })

  test('Previous is off at the first stop', () => {
    setup(0)
    expect((screen.getByRole('button', { name: 'Previous' }) as HTMLButtonElement).disabled).toBe(true)
  })
})
