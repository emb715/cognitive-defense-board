import { fireEvent, render, screen } from '@testing-library/react'
import { useRef, useState } from 'react'
import { describe, expect, test, vi } from 'vitest'
import { BoardMenu, NewMenu } from '../src/Panels.tsx'

/** A menu button and its menu, as the top bar has them. */
function Bar() {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  return (
    <>
      <button ref={button} onClick={() => setOpen(o => !o)}>Boards</button>
      <span>elsewhere</span>
      {open && <BoardMenu boards={[]} currentId={null} trigger={button} onOpen={() => {}} onDelete={() => {}} onClose={() => setOpen(false)} />}
    </>
  )
}

const press = (el: Element) => {
  fireEvent.mouseDown(el)
  fireEvent.click(el)
}

describe('menus', () => {
  test('the menu button toggles it, and a press outside or Esc closes it', () => {
    render(<Bar />)
    const button = screen.getByRole('button', { name: 'Boards' })
    press(button)
    expect(screen.queryByRole('menu')).not.toBeNull()
    press(button)
    expect(screen.queryByRole('menu')).toBeNull()
    press(button)
    press(screen.getByText('elsewhere'))
    expect(screen.queryByRole('menu')).toBeNull()
    press(button)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
  })

  test('New holds every way to make a board, and picking one closes it', () => {
    const onClose = vi.fn()
    const onDemo = vi.fn()
    render(<NewMenu onExplain={vi.fn()} onPlan={vi.fn()} onBlank={vi.fn()} onDemo={onDemo} onClose={onClose} />)
    expect(screen.getAllByRole('menuitem').map(b => b.querySelector('span')?.textContent)).toEqual(['Explain a change…', 'Board from a plan…', 'Blank board', 'Load the demo board'])
    fireEvent.click(screen.getByText('Load the demo board'))
    expect(onClose).toHaveBeenCalled()
    expect(onDemo).toHaveBeenCalled()
  })
})
