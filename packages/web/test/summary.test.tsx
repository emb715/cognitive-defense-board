import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import type { Item } from '../../core/src/types.ts'
import type { Work } from '../src/api.ts'
import { withoutStandings } from '../src/model.ts'
import { SummaryPanel, summarize } from '../src/summary.tsx'

const card = (id: string, role: string, title: string, body: string, extra: Record<string, unknown> = {}): Item =>
  ({ id, kind: 'card', by: 'claude', role, title, body, x: 0, y: 0, w: 340, h: 200, z: 0, rev: 0, ...extra }) as Item
const group = (id: string, title: string, y: number): Item => ({ id, kind: 'group', title, x: 0, y, w: 500, h: 300, z: 0, rev: 0 }) as Item

const items: Item[] = [
  group('g2', 'Change map', 900),
  group('g1', 'Summary', 0),
  card('s', 'summary', 'In short', 'Global quests run server-side.'),
  card('heat', 'area', 'Where it changed', 'legend'),
  card('a1', 'area', 'server/core', 'x\n3 files, +200 −10, 2 commits', { status: 'cant_explain' }),
  card('a2', 'area', 'server/host', 'y\n1 file, +40 −0, 1 commit'),
  card('d1', 'decision', 'Reuse tables', 'Decided: x'),
  card('t', 'timeline', 'How the work went', 'legend'),
  card('day', 'timeline', '2026-11-30', '27 commits: a; b'),
  card('st', 'study', 'Study: server/core', 're-read', { group: 'sg' }),
  group('sg', 'Study cards', 2000)
]
const change = { id: 'c1', name: 'Global quests', scope: { prs: [291, 298] } } as unknown as Work

describe('the Summary tab', () => {
  test('counts the change from the board itself, sections in reading order', () => {
    const s = summarize(items)
    expect(s.text).toBe('Global quests run server-side.')
    expect(Object.fromEntries(s.numbers.map(n => [n.label, n.value]))).toEqual({ 'areas changed': 2, files: 4, 'lines added': 240, 'lines removed': 10, commits: 27, decisions: 1 })
    expect(s.sections.map(x => x.title)).toEqual(['Summary', 'Change map', 'Study cards'])
  })

  test('opens the brief, goes to a section, and turns readiness on', async () => {
    const onReadiness = vi.fn()
    const onFocus = vi.fn()
    const onOpenBrief = vi.fn()
    const user = userEvent.setup()
    render(<SummaryPanel items={items} change={change} readiness={false} onReadiness={onReadiness} onOpenBrief={onOpenBrief} onFocus={onFocus} />)
    expect(screen.getByText('PRs #291 #298')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Open the brief' }))
    await user.click(screen.getByRole('button', { name: 'Change map' }))
    await user.click(screen.getByRole('switch'))
    expect(onOpenBrief).toHaveBeenCalled()
    expect(onFocus).toHaveBeenCalledWith('g2')
    expect(onReadiness).toHaveBeenCalledWith(true)
    expect(screen.getByText(/Off: the board and the brief only explain/)).toBeTruthy()
  })

  test('with readiness off the board shows no marks and no study cards', () => {
    const shown = withoutStandings(items)
    expect(shown.some(i => i.id === 'st' || i.id === 'sg')).toBe(false)
    expect(shown.find(i => i.id === 'a1')).not.toHaveProperty('status', 'cant_explain')
    expect(shown.find(i => i.id === 'a2')).toBeTruthy()
  })
})
