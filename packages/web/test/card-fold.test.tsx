import { ReactFlowProvider, type NodeProps } from '@xyflow/react'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import type { Item } from '../../core/src/types.ts'
import { CardNode, NodeActionsContext, type ItemNode, type NodeActions } from '../src/nodes.tsx'

const body = 'Chose a queue over polling.\nPolling cost a request a second per tab.\nThe queue drops nothing on restart.\nRetries back off.'
const card = { id: 'c1', kind: 'card', title: 'Queue, not polling', body, by: 'agent', role: 'decision', x: 0, y: 0, w: 280, h: 160, z: 1, rev: 1 } as Item

const actions = (extra: Partial<NodeActions> = {}): NodeActions => ({
  editingId: null,
  startEditing: vi.fn(),
  commit: vi.fn(),
  stopEditing: vi.fn(),
  resize: vi.fn(), place: vi.fn(),
  citations: {},
  hand: vi.fn(),
  openCitation: vi.fn(),
  busy: new Set(),
  diagramFor: () => undefined,
  heatFor: () => undefined,
  impactFor: () => undefined,
  timelineFor: () => undefined,
  optionsFor: () => undefined,
  risksFor: () => undefined,
  dataModelFor: () => undefined,
  threatFor: () => undefined,
  contextFor: () => undefined,
  glossary: [],
  focus: vi.fn(),
  comments: {},
  openComments: vi.fn(),
  toggleFold: vi.fn(),
  offerArea: vi.fn(),
  ...extra
})

const show = (fold: 'short' | 'full' | undefined, a = actions()) => {
  const props = { id: 'c1', data: { item: card, fold }, selected: false } as unknown as NodeProps<ItemNode>
  render(
    <ReactFlowProvider>
      <NodeActionsContext.Provider value={a}>
        <CardNode {...props} />
      </NodeActionsContext.Provider>
    </ReactFlowProvider>
  )
  return a
}

describe('a long card', () => {
  test('folded, it shows the title and its first two lines, with a way to open it', () => {
    show('short')
    expect(screen.getByText('Queue, not polling')).toBeTruthy()
    const text = document.querySelector('.card-short')!
    expect(text.textContent).toBe('Chose a queue over polling.\nPolling cost a request a second per tab.')
    expect(screen.getByRole('button', { name: 'more' }).getAttribute('aria-expanded')).toBe('false')
  })

  test('opens on a click on "more" or on its text', () => {
    const a = show('short')
    fireEvent.click(screen.getByRole('button', { name: 'more' }))
    fireEvent.click(document.querySelector('.card-short')!)
    expect(a.toggleFold).toHaveBeenCalledTimes(2)
    expect(a.toggleFold).toHaveBeenCalledWith('c1')
  })

  test('Enter on "more" stays with the button, so the canvas does not start editing', () => {
    show('short')
    const behind = vi.fn()
    window.addEventListener('keydown', behind)
    fireEvent.keyDown(screen.getByRole('button', { name: 'more' }), { key: 'Enter' })
    window.removeEventListener('keydown', behind)
    expect(behind).not.toHaveBeenCalled()
  })

  test('opened, it shows the full text and a way to fold it again', () => {
    const a = show('full')
    expect(document.querySelector('.card-body')!.textContent).toBe(body)
    fireEvent.click(screen.getByRole('button', { name: 'less' }))
    expect(a.toggleFold).toHaveBeenCalledWith('c1')
  })

  test('a card that does not fold shows as it always has', () => {
    show(undefined)
    expect(document.querySelector('.card-body')!.textContent).toBe(body)
    expect(screen.queryByRole('button', { name: /more|less/ })).toBeNull()
  })

  test('while being edited, it shows the editor, not the short version', () => {
    show('short', actions({ editingId: 'c1' }))
    expect(screen.getByLabelText('Edit text')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'more' })).toBeNull()
  })
})
