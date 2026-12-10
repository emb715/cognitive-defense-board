import { act, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { THREAT_TITLE, contextBody } from '../../core/src/context-diagrams.ts'
import type { Item } from '../../core/src/types.ts'
import { CitePreviewLayer, PREVIEW_DELAY, hidePreview } from '../src/cite-preview.tsx'
import { ContextDiagram, ThreatModel, contextFor, threatFor } from '../src/context-diagrams.tsx'
import { Glossed, GlossaryList, glossaryOf } from '../src/glossary.tsx'

const card = (id: string, title: string, body: string, extra: Partial<Item> = {}): Item =>
  ({ id, kind: 'card', by: 'claude', role: 'boundary', title, body, group: 'g', x: 0, y: 0, w: 340, h: 200, z: 0, rev: 0, ...extra }) as Item

describe('the threat model on the board', () => {
  const items: Item[] = [
    card('lead', THREAT_TITLE, 'legend'),
    card('b1', 'If a player is hostile', 'Sends: a hand-in\nCrosses into: Game server\nCan reach: quests\nStopped by: the quest checks', { y: 300 }),
    card('b2', 'If a player is hostile', 'Sends: an amount\nCrosses into: Game server\nCan reach: payments\nStopped by: not recorded\nGap: negative amounts', { y: 300, x: 400 }),
    card('b3', 'If an admin is hostile', 'Can reach: refunds\nStopped by: a role check', { y: 600 }),
    card('other', 'If a bot is hostile', 'Can reach: x\nStopped by: y', { group: 'h' })
  ]

  test('takes the boundary cards in its section, in board order', () => {
    const inputs = threatFor(items, items[0]!)
    expect(inputs.map(i => [i.id, i.zone, i.crosses])).toEqual([
      ['b1', 'Game server', 'a hand-in'],
      ['b2', 'Game server', 'an amount'],
      ['b3', 'The system', 'refunds']
    ])
  })

  test('draws zones, actors outside, inputs labelled with their check; gaps in red; an input goes to its card', () => {
    const go = vi.fn()
    const { container, getByRole } = render(<ThreatModel inputs={threatFor(items, items[0]!)} go={go} />)
    expect(getByRole('img').getAttribute('aria-label')).toBe('Threat model: 3 untrusted inputs into 2 trusted zones, 1 with a gap')
    expect([...container.querySelectorAll('.zone-name')].map(z => z.textContent)).toEqual(['Game server', 'The system'])
    expect([...container.querySelectorAll('.hostile text')].map(z => z.textContent)).toEqual(['a player', 'an admin'])
    const inputs = [...container.querySelectorAll('.input')]
    expect(inputs.map(i => i.querySelector('.check')!.textContent)).toEqual(['the quest checks', 'no check', 'a role check'])
    expect(inputs.map(i => i.hasAttribute('data-gap'))).toEqual([false, true, false])
    fireEvent.click(inputs[1]!)
    expect(go).toHaveBeenCalledWith('b2')
    fireEvent.keyDown(inputs[2]!, { key: 'Enter' })
    expect(go).toHaveBeenLastCalledWith('b3')
  })
})

describe('the system context on the board', () => {
  const body = contextBody({
    summary: 'Adds installments.',
    system: { name: 'Argentum', does: 'an online game' },
    people: [{ name: 'Player', does: 'buys items', to: 'Game client' }],
    externals: [{ name: 'Payment provider', does: 'charges cards', to: 'Game server' }],
    containers: [
      { name: 'Game client', does: 'draws screens', changed: false },
      { name: 'Game server', does: 'runs rules', changed: true }
    ]
  })

  test('a context card draws its system, highlighting the changed containers', () => {
    const input = contextFor(card('c', 'System context', body, { role: 'context' }))!
    expect(contextFor(card('x', 'System context', body, { role: 'overview' }))).toBeUndefined()
    const { container, getByRole } = render(<ContextDiagram input={input} />)
    expect(getByRole('img').getAttribute('aria-label')).toBe('System context: Argentum, 2 containers, 1 changed')
    expect([...container.querySelectorAll('.c4-container')].map(c => [c.querySelector('.node-name')!.textContent, c.hasAttribute('data-changed')])).toEqual([
      ['Game client', false],
      ['Game server', true]
    ])
    expect(container.querySelector('.c4-person .node-name')!.textContent).toBe('Player')
    expect(container.querySelector('.c4-external .node-name')!.textContent).toBe('Payment provider')
    expect(container.querySelectorAll('.c4-edge')).toHaveLength(2)
  })
})

describe('the glossary on the board', () => {
  afterEach(() => {
    hidePreview()
    vi.useRealTimers()
  })
  const items: Item[] = [card('g', 'Glossary', 'Installment — One of the payments a purchase is split into.\nGlobalQuestDate — The in-game date.', { role: 'glossary' })]

  test('the glossary card lists every term', () => {
    const terms = glossaryOf(items)
    const { container } = render(<GlossaryList terms={terms} />)
    expect([...container.querySelectorAll('dt')].map(d => d.textContent)).toEqual(['Installment', 'GlobalQuestDate'])
    expect(glossaryOf([])).toEqual([])
  })

  test('terms in card text are marked, not inside code, and show their meaning on hover', () => {
    vi.useFakeTimers()
    const terms = glossaryOf(items)
    const { container } = render(
      <>
        <div className="card-body">
          <Glossed text="Each installment waits for the GlobalQuestDate; see `installment` in server/installment.rs." terms={terms} />
        </div>
        <CitePreviewLayer />
      </>
    )
    const marked = [...container.querySelectorAll('.term')]
    expect(marked.map(m => m.textContent)).toEqual(['installment', 'GlobalQuestDate'])
    expect(container.textContent).toBe('Each installment waits for the GlobalQuestDate; see `installment` in server/installment.rs.')
    fireEvent.mouseEnter(marked[0]!)
    act(() => vi.advanceTimersByTime(PREVIEW_DELAY))
    const pop = document.querySelector('.cite-preview')!
    expect(pop.getAttribute('data-kind')).toBe('term')
    expect(pop.querySelector('.cite-preview-heading')!.textContent).toBe('Installment')
    expect(pop.querySelector('.cite-preview-text')!.textContent).toBe('One of the payments a purchase is split into.')
    fireEvent.mouseLeave(marked[0]!)
    expect(document.querySelector('.cite-preview')).toBeNull()
  })

  test('with no glossary the text is untouched', () => {
    const { container } = render(<Glossed text="an installment" terms={[]} />)
    expect(container.innerHTML).toBe('an installment')
  })
})
