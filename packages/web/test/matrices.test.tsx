import { render } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import { optionsLines, riskLines } from '../../core/src/diagrams.ts'
import type { Item } from '../../core/src/types.ts'
import { OptionsMatrices, RiskMatrix, optionsFor, risksFor } from '../src/diagrams.tsx'
import { summarize } from '../src/summary.tsx'

const card = (id: string, title: string, body: string, extra: Partial<Item> = {}): Item =>
  ({ id, kind: 'card', by: 'claude', role: 'decision', title, body, group: 'g', x: 0, y: 0, w: 340, h: 200, z: 0, rev: 0, ...extra }) as Item

const matrixBody = (owner: string) =>
  [
    'Decided: Redis',
    'Options: Postgres',
    ...optionsLines({
      criteria: ['Latency', 'Simplicity'],
      options: [
        { name: 'Redis', chosen: true, inferred: false, cells: [{ rating: 'good', note: 'in memory' }, { rating: 'poor', note: 'a new service' }] },
        { name: 'Postgres', chosen: false, inferred: true, cells: [{ rating: 'poor', note: '' }, { note: '' }] }
      ]
    }),
    owner
  ].join('\n')

describe('the options matrix card', () => {
  test('takes the decision cards in its section that compare options, in board order; a title goes to its card', () => {
    const lead = card('lead', 'How the options compare', 'legend')
    const items: Item[] = [
      lead,
      card('b', 'Second', matrixBody('Reason given by: you'), { x: 400 } as Partial<Item>),
      card('a', 'First', matrixBody('Red flag: the agent picked it. No person gave the reason.')),
      card('plain', 'Not compared', 'Decided: x\nOptions: no alternatives recorded'),
      card('far', 'Elsewhere', matrixBody(''), { group: 'h' } as Partial<Item>)
    ]
    const decisions = optionsFor(items, lead)
    expect(decisions.map(d => [d.id, d.redFlag])).toEqual([['a', true], ['b', false]])
    const go = vi.fn()
    const { container } = render(<OptionsMatrices decisions={decisions} go={go} />)
    expect(container.querySelectorAll('.decision-matrix')).toHaveLength(2)
    expect(container.querySelectorAll('.red-flag')).toHaveLength(1)
    expect(container.querySelectorAll('.option[data-chosen]')).toHaveLength(2)
    expect(container.querySelectorAll('.option[data-inferred]')).toHaveLength(2)
    expect(container.querySelectorAll('.chosen')).toHaveLength(2)
    const cells = [...container.querySelectorAll('.decision-matrix')[0]!.querySelectorAll('.cell')]
    expect(cells.map(c => c.getAttribute('data-rating'))).toEqual(['good', 'poor', 'poor', 'none'])
    expect(cells[0]!.querySelector('title')!.textContent).toBe('Redis on Latency: good, in memory')
    ;(container.querySelectorAll('.decision-title')[1] as SVGGElement).dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(go).toHaveBeenCalledWith('b')
  })

  test('an edit to a decision card redraws it', () => {
    const lead = card('lead', 'How the options compare', 'legend')
    const before = optionsFor([lead, card('a', 'First', matrixBody(''))], lead)
    const after = optionsFor([lead, card('a', 'First', matrixBody('').replace('good, in memory', 'ok, in memory'))], lead)
    expect(before[0]!.matrix.options[0]!.cells[0]!.rating).toBe('good')
    expect(after[0]!.matrix.options[0]!.cells[0]!.rating).toBe('ok')
  })
})

describe('the risk matrix card', () => {
  const risk = (id: string, title: string, role: string, levels: string[], extra: Partial<Item> = {}) => card(id, title, ['Detail', ...levels].join('\n'), { role, ...extra } as Partial<Item>)

  test('places each rated risk by likelihood and impact, shaped by kind; a dot goes to its card', () => {
    const lead = card('grid', 'Risk matrix', 'legend', { role: 'risk' } as Partial<Item>)
    const items: Item[] = [
      lead,
      risk('r', 'Risk: Redis down', 'risk', riskLines('low', 'high')),
      risk('l', 'Loose end: No retry', 'loose_end', riskLines('medium', 'medium'), { x: 400 } as Partial<Item>),
      risk('f', 'Follow-up: Docs', 'follow_up', riskLines('high', 'low'), { x: 800 } as Partial<Item>),
      risk('u', 'Risk: Unrated', 'risk', [], { y: 300 } as Partial<Item>),
      risk('x', 'Risk: Other section', 'risk', riskLines('high', 'high'), { group: 'h' } as Partial<Item>)
    ]
    const risks = risksFor(items, lead)
    expect(risks.map(r => [r.id, r.title, r.kind, r.likelihood, r.impact])).toEqual([
      ['r', 'Redis down', 'risk', 'low', 'high'],
      ['l', 'No retry', 'loose_end', 'medium', 'medium'],
      ['f', 'Docs', 'follow_up', 'high', 'low'],
      ['u', 'Unrated', 'risk', undefined, undefined]
    ])
    const go = vi.fn()
    const { container } = render(<RiskMatrix risks={risks} go={go} />)
    expect(container.querySelectorAll('.zone')).toHaveLength(9)
    const dots = [...container.querySelectorAll('.risk-dot')]
    expect(dots.map(d => d.getAttribute('data-kind'))).toEqual(['risk', 'loose_end', 'follow_up'])
    expect(dots[2]!.querySelector('rect')).not.toBeNull()
    expect(dots[0]!.querySelector('circle')).not.toBeNull()
    expect(dots[1]!.querySelector('.dot-label')!.textContent).toBe('No retry')
    expect(container.querySelector('svg')!.getAttribute('aria-label')).toBe('3 of 4 risks placed by likelihood and impact')
    ;(dots[1] as SVGGElement).dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(go).toHaveBeenCalledWith('l')
  })

  test('the Summary tab counts decisions and risks, not the matrix cards', () => {
    const items: Item[] = [
      card('lead', 'How the options compare', 'legend'),
      card('a', 'First', matrixBody('')),
      card('grid', 'Risk matrix', 'legend', { role: 'risk' } as Partial<Item>),
      risk('r', 'Risk: Redis down', 'risk', riskLines('low', 'high'))
    ]
    const numbers = Object.fromEntries(summarize(items).numbers.map(n => [n.label, n.value]))
    expect(numbers.decisions).toBe(1)
    expect(numbers['risks and loose ends']).toBe(1)
  })
})
