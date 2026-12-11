import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import type { Item } from '../../core/src/types.ts'
import { DataModel, DiffView, FlowDiagram, HeatMap, ImpactGraph, SequenceDiagram, StateDiagram, TimelineStrip, dataModelFor, flowDiagrams, heatFor, impactFor, timelineFor } from '../src/diagrams.tsx'

const card = (id: string, title: string, body: string, extra: Partial<Item> = {}): Item =>
  ({ id, kind: 'card', by: 'claude', role: 'overview', title, body, group: 'g', x: 0, y: 0, w: 340, h: 200, z: 0, rev: 0, ...extra }) as Item

describe('diagrams drawn from the board', () => {
  test('"How it works" takes the overview cards in its section and the arrows between them', () => {
    const items: Item[] = [
      card('lead', 'How it works', 'The loop ticks; the rules decide.'),
      card('loop', 'Game loop', 'Sends the date\nArea: server/app'),
      card('rules', 'Rules', 'Decides starts and ends'),
      card('elsewhere', 'Other', 'not in this section', { group: 'h' }),
      { id: 'f', kind: 'arrow', from: 'loop', to: 'rules', label: 'GlobalQuestDate', z: 0, rev: 0 },
      { id: 'x', kind: 'arrow', from: 'loop', to: 'elsewhere', label: 'ignored', z: 0, rev: 0 }
    ]
    const d = flowDiagrams(items).get('lead')!
    expect(d.parts.map(p => [p.name, p.does])).toEqual([['Game loop', 'Sends the date'], ['Rules', 'Decides starts and ends']])
    expect(d.flows).toEqual([{ from: 'loop', to: 'rules', label: 'GlobalQuestDate' }])
    const { container } = render(<FlowDiagram input={d} />)
    expect(container.querySelectorAll('.part')).toHaveLength(2)
    expect(container.querySelector('.badge title')!.textContent).toBe('1. GlobalQuestDate')
  })

  test('a part drags to a new spot, kept through onPlace; Reset layout clears it', () => {
    const input = { parts: ['a', 'b'].map(id => ({ id, name: id, does: '' })), flows: [{ from: 'a', to: 'b', label: '' }] }
    const onPlace = vi.fn()
    const { container, rerender } = render(<FlowDiagram input={input} onPlace={onPlace} />)
    const part = container.querySelectorAll('.part')[1]!
    expect(part.classList.contains('nodrag')).toBe(true)
    const x = Number(part.querySelector('rect')!.getAttribute('x'))
    fireEvent.pointerDown(part, { button: 0, clientX: 10, clientY: 10 })
    fireEvent.pointerMove(part, { clientX: 70, clientY: 40 })
    expect(Number(part.querySelector('rect')!.getAttribute('x'))).toBe(x + 60)
    fireEvent.pointerUp(part)
    expect(onPlace).toHaveBeenCalledWith({ b: { x: x + 60, y: expect.any(Number) } })

    // A click without a move keeps nothing.
    onPlace.mockClear()
    fireEvent.pointerDown(part, { button: 0, clientX: 10, clientY: 10 })
    fireEvent.pointerUp(part)
    expect(onPlace).not.toHaveBeenCalled()

    rerender(<FlowDiagram input={{ ...input, placed: { b: { x: 500, y: 20 } } }} onPlace={onPlace} />)
    fireEvent.click(screen.getByRole('button', { name: 'Reset layout' }))
    expect(onPlace).toHaveBeenCalledWith(null)
  })

  test('without onPlace the drawing is fixed', () => {
    const input = { parts: [{ id: 'a', name: 'a', does: '' }], flows: [], placed: { a: { x: 50, y: 50 } } }
    const { container } = render(<FlowDiagram input={input} />)
    expect(container.querySelector('.part')!.classList.contains('nodrag')).toBe(false)
    expect(screen.queryByRole('button', { name: 'Reset layout' })).toBeNull()
  })

  test('a sequence step anchored to code opens it; one without an anchor does nothing', () => {
    const open = vi.fn()
    const body = 'Starts when: a player hands in\n1. Client → Host: hand-in (server/host/quests.rs:14)\n2. Host → Rules: global_block (server/core/quest.rs, line not found)'
    const cite = { label: 'abc server/host/quests.rs:14', title: 'quests.rs:14', kind: 'code', source: 'git', at: 1, text: '' }
    const { container } = render(<SequenceDiagram body={body} evidence={['code:abc:server/host/quests.rs:14']} citations={{ 'code:abc:server/host/quests.rs:14': cite } as never} open={open} />)
    const steps = container.querySelectorAll('.step')
    expect(steps).toHaveLength(2)
    expect(container.querySelectorAll('.actor')).toHaveLength(3)
    ;(steps[0] as SVGGElement).dispatchEvent(new MouseEvent('click', { bubbles: true }))
    ;(steps[1] as SVGGElement).dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(open).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledWith(cite)
    expect(steps[1]!.querySelector('title')!.textContent).toMatch(/line not found/)
  })

  test('the heat map takes the area cards beside it and a tile goes to its card', () => {
    const area = (id: string, title: string, stats: string, extra: Partial<Item> = {}) => card(id, title, `About it.\n${stats}\n· a.rs`, { role: 'area', ...extra } as Partial<Item>)
    const lead = card('heat', 'Where it changed', 'legend', { role: 'area' } as Partial<Item>)
    const items: Item[] = [lead, area('q', 'server/quests', '4 files, +300 −20, 3 commits', { status: 'defended' } as Partial<Item>), area('n', 'server/npc', '1 file, +10 −0, 1 commit'), area('far', 'other/place', '1 file, +5 −5, 1 commit', { group: 'h' })]
    const tiles = heatFor(items, lead)
    expect(tiles.map(t => [t.name, t.additions + t.deletions, t.status])).toEqual([['server/quests', 320, 'defended'], ['server/npc', 10, undefined]])
    const go = vi.fn()
    const { container } = render(<HeatMap tiles={tiles} go={go} />)
    const drawn = container.querySelectorAll('.tile')
    expect(drawn).toHaveLength(2)
    expect(drawn[0]!.getAttribute('data-status')).toBe('defended')
    expect(drawn[1]!.getAttribute('data-status')).toBe('unasked')
    ;(drawn[1] as SVGGElement).dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(go).toHaveBeenCalledWith('n')
  })

  test('the impact graph: dependents go to their card, a changed area to its area card', () => {
    const lead = card('g', 'What depends on it', 'legend', { role: 'impact' } as Partial<Item>)
    const dep = card('d', 'Depends on it: server/host', '84 places here depend on what the change touched (81 by importing a changed file).\nInto: server/core (60)', { role: 'impact' } as Partial<Item>)
    const reading = card('r', 'server/app', 'the model reading', { role: 'impact' } as Partial<Item>)
    const areaCard = card('ac', 'server/core', 'x\n1 file, +1 −0, 1 commit', { role: 'area', group: 'map' } as Partial<Item>)
    const data = impactFor([lead, dep, reading, areaCard], lead)
    expect(data.cards.map(c => c.id)).toEqual(['d'])
    expect(data.areaCard).toEqual({ 'server/core': 'ac' })
    const go = vi.fn()
    const { container } = render(<ImpactGraph {...data} go={go} />)
    ;(container.querySelector('.dep') as SVGGElement).dispatchEvent(new MouseEvent('click', { bubbles: true }))
    ;(container.querySelector('.changed') as SVGGElement).dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(go.mock.calls).toEqual([['d'], ['ac']])
    expect(container.querySelectorAll('.use')).toHaveLength(1)
  })

  test('the timeline strip takes the day cards in board order and a column goes to its day', () => {
    const lead = card('s', 'How the work went', 'legend', { role: 'timeline' } as Partial<Item>)
    const later = card('d2', '2026-12-01', '2 failed checks: validate', { role: 'timeline', x: 400 } as Partial<Item>)
    const first = card('d1', '2026-11-30', '27 commits: a\nMerged #291 rules', { role: 'timeline', x: 0 } as Partial<Item>)
    const days = timelineFor([lead, later, first], lead)
    expect(days.map(d => d.id)).toEqual(['d1', 'd2'])
    const go = vi.fn()
    const { container } = render(<TimelineStrip episodes={days} go={go} />)
    expect([...container.querySelectorAll('.lane text')].map(t => t.textContent)).toEqual(['Commits', 'PRs', 'Failed checks'])
    ;(container.querySelectorAll('.period')[1] as SVGGElement).dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(go).toHaveBeenCalledWith('d2')
  })

  test('a diff card draws old and new side by side', () => {
    const body = ['modified · +1 −1 · run global quests', '@@ -10,2 +10,2 @@ fn tick()', ' let now = clock();', '-if now > end {', '+if now >= end {', '… more in the commit'].join('\n')
    const { container } = render(<DiffView body={body} />)
    expect(container.querySelector('.diff-summary')!.textContent).toBe('modified · +1 −1 · run global quests')
    expect(container.querySelector('.code.del')!.textContent).toBe('if now > end {')
    expect(container.querySelector('.code.add')!.textContent).toBe('if now >= end {')
    expect([...container.querySelectorAll('.ln')].map(td => td.textContent)).toEqual(['10', '10', '11', '11'])
    expect(container.textContent).toMatch(/More in the commit/)
  })

  test('a lifecycle card draws its states and transitions; an anchored transition opens its line', () => {
    const open = vi.fn()
    const body = [
      'States: inactive, active, locked, finished',
      'Starts in: inactive',
      'Ends in: finished',
      'inactive → active: start date reached [if enough players] (server/quests.rs:12)',
      'active → locked: boss spawns (server/boss.rs, line not found)',
      'locked → active: boss dies',
      'active → finished: contributions full',
      'active → active: hand-in'
    ].join('\n')
    const cite = { label: 'abc server/quests.rs:12', title: 'quests.rs:12', kind: 'code', source: 'git', at: 1, text: '' }
    const { container } = render(<StateDiagram body={body} evidence={['code:abc:server/quests.rs:12']} citations={{ 'code:abc:server/quests.rs:12': cite } as never} open={open} />)
    expect([...container.querySelectorAll('.state text')].map(t => t.textContent)).toEqual(['inactive', 'active', 'locked', 'finished'])
    expect(container.querySelectorAll('.state[data-final] rect.inner')).toHaveLength(1)
    expect(container.querySelector('.start')).not.toBeNull()
    const moves = container.querySelectorAll('.transition')
    expect(moves).toHaveLength(5)
    expect([...moves].map(m => m.getAttribute('data-kind'))).toEqual(['forward', 'forward', 'back', 'forward', 'self'])
    expect(moves[0]!.textContent).toBe('start date reached [enough pl…')
    ;(moves[0] as SVGGElement).dispatchEvent(new MouseEvent('click', { bubbles: true }))
    ;(moves[1] as SVGGElement).dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(open).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledWith(cite)
    expect(moves[1]!.querySelector('title')!.textContent).toBe('active → locked: boss spawns (server/boss.rs, line not found)')
    expect(render(<StateDiagram body="States: a, b" evidence={[]} citations={{}} open={open} />).container.innerHTML).toBe('')
  })

  test('the data model takes the data cards in its section, links relations by name, and a box goes to its card', () => {
    const data = (id: string, title: string, body: string, extra: Partial<Item> = {}) => card(id, title, body, { role: 'data', ...extra } as Partial<Item>)
    const lead = data('dm', 'Data model', 'legend')
    const quest = data('q', 'GlobalQuest', 'Shape: a row per quest\nWhy: v0\nFields:\n- id: u32 · key\n- state: QuestState\nRelations:\n- 1–n → contribution · collects\n- 1–1 → Ghost')
    const contribution = data('c', 'Contribution', 'Shape: rows per player\nFields:\n- amount: u32')
    const cache = data('x', 'Cache', 'Shape: a map in memory')
    const far = data('far', 'Elsewhere', 'Shape: x\nFields:\n- a: b', { group: 'h' })
    const entities = dataModelFor([lead, quest, contribution, cache, far], lead)
    expect(entities.map(e => e.name)).toEqual(['GlobalQuest', 'Contribution', 'Cache'])
    expect(entities[0]!.relations).toEqual([{ cardinality: '1–n', to: 'c', label: 'collects' }])
    expect(entities[2]!.note).toBe('a map in memory')
    const go = vi.fn()
    const { container } = render(<DataModel entities={entities} go={go} />)
    expect([...container.querySelectorAll('.entity-name')].map(t => t.textContent)).toEqual(['GlobalQuest', 'Contribution', 'Cache'])
    expect([...container.querySelectorAll('.entity')[0]!.querySelectorAll('.field')].map(t => t.textContent)).toEqual(['id u32 key', 'state QuestState'])
    expect([...container.querySelectorAll('.cardinality')].map(t => t.textContent)).toEqual(['1', 'n'])
    expect(container.querySelector('.relation-label')!.textContent).toBe('collects')
    ;(container.querySelectorAll('.entity')[1] as SVGGElement).dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(go).toHaveBeenCalledWith('c')
  })
})
