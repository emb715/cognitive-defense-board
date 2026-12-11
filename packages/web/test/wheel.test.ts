import { afterEach, describe, expect, test } from 'vitest'
import { cardKeepsWheel, routeWheel } from '../src/wheel.ts'

afterEach(() => document.body.replaceChildren())

/** A card body; `scroll` gives it room to scroll (jsdom has no layout, so the sizes are set by hand). */
function body(scroll?: { top: number; client: number; height: number }): HTMLElement {
  const el = document.createElement('div')
  el.className = 'card-body scroll-body'
  el.style.overflowY = 'auto'
  const text = document.createElement('p')
  el.append(text)
  document.body.append(el)
  if (scroll) {
    Object.defineProperty(el, 'clientHeight', { value: scroll.client })
    Object.defineProperty(el, 'scrollHeight', { value: scroll.height })
    el.scrollTop = scroll.top
  }
  return el
}

const down = { deltaX: 0, deltaY: 40, ctrlKey: false }
const up = { deltaX: 0, deltaY: -40, ctrlKey: false }

describe('the wheel over a card', () => {
  test('pans the board when the card has nothing to scroll', () => {
    const el = body()
    expect(cardKeepsWheel(el.firstChild, down)).toBe(false)
  })

  test('scrolls the card while it has more to show that way', () => {
    const el = body({ top: 0, client: 100, height: 300 })
    expect(cardKeepsWheel(el.firstChild, down)).toBe(true)
    expect(cardKeepsWheel(el.firstChild, up)).toBe(false)
  })

  test('hands the wheel back to the board at the end of the card', () => {
    const el = body({ top: 200, client: 100, height: 300 })
    expect(cardKeepsWheel(el.firstChild, down)).toBe(false)
    expect(cardKeepsWheel(el.firstChild, up)).toBe(true)
  })

  test('a pinch or Ctrl-wheel always zooms the board', () => {
    const el = body({ top: 0, client: 100, height: 300 })
    expect(cardKeepsWheel(el.firstChild, { ...down, ctrlKey: true })).toBe(false)
  })

  test('routeWheel marks the body for React Flow only while the card keeps the wheel', () => {
    const el = body({ top: 0, client: 100, height: 300 })
    const wheel = (init: WheelEventInit) => {
      const event = new WheelEvent('wheel', init)
      Object.defineProperty(event, 'target', { value: el.firstChild })
      routeWheel(event)
    }
    wheel({ deltaY: 40 })
    expect(el.classList.contains('nowheel')).toBe(true)
    wheel({ deltaY: -40 })
    expect(el.classList.contains('nowheel')).toBe(false)
  })
})
