import { render } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import type { Item } from '../../core/src/types.ts'
import { FlowDiagram, SequenceDiagram, flowDiagrams } from '../src/diagrams.tsx'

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
})
