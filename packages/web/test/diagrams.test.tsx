import { render } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import type { Item } from '../../core/src/types.ts'
import { DiffView, FlowDiagram, HeatMap, ImpactGraph, SequenceDiagram, TimelineStrip, flowDiagrams, heatFor, impactFor, timelineFor } from '../src/diagrams.tsx'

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
})
