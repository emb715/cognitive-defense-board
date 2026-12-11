import { ReactFlowProvider } from '@xyflow/react'
import { render } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import type { Item } from '../../core/src/types.ts'
import { dataModelFor } from '../src/diagrams.tsx'
import { CardNode, NodeActionsContext, type NodeActions } from '../src/nodes.tsx'

const card = (id: string, title: string, body: string, extra: Partial<Item> = {}): Item =>
  ({ id, kind: 'card', by: 'claude', role: 'data', title, body, group: 'g', x: 0, y: 0, w: 340, h: 200, z: 0, rev: 0, ...extra }) as Item

function show(item: Item, over: Partial<NodeActions> = {}) {
  const actions: NodeActions = {
    editingId: null, startEditing: vi.fn(), commit: vi.fn(), stopEditing: vi.fn(), resize: vi.fn(), place: vi.fn(), citations: {}, hand: vi.fn(), openCitation: vi.fn(), busy: new Set(),
    diagramFor: () => undefined, heatFor: () => undefined, impactFor: () => undefined, timelineFor: () => undefined, optionsFor: () => undefined, risksFor: () => undefined, dataModelFor: () => undefined, threatFor: () => undefined, contextFor: () => undefined, glossary: [], toggleFold: vi.fn(), offerArea: vi.fn(), focus: vi.fn(), comments: {}, openComments: vi.fn(),
    ...over
  }
  const props = { id: item.id, data: { item }, selected: false } as unknown as Parameters<typeof CardNode>[0]
  return render(
    <ReactFlowProvider>
      <NodeActionsContext.Provider value={actions}>
        <CardNode {...props} />
      </NodeActionsContext.Provider>
    </ReactFlowProvider>
  )
}

describe('diagram cards on the board', () => {
  test('a lifecycle card is drawn as a state diagram and labelled as one', () => {
    const { container } = show(card('l', 'A global quest', 'States: inactive, active\nStarts in: inactive\ninactive → active: start', { role: 'lifecycle' } as Partial<Item>))
    expect(container.querySelector('.card-figure svg.states')).not.toBeNull()
    expect(container.querySelector('.chip')!.textContent).toBe('Lifecycle')
    expect(container.querySelector('.cite[data-inferred]')).not.toBeNull()
  })

  test('the data model card draws the structures beside it and goes to one on click', () => {
    const lead = card('dm', 'Data model', 'Each box is a data structure.')
    const items = [lead, card('q', 'Quest', 'Shape: rows\nFields:\n- id: u32 · key')]
    const focus = vi.fn()
    const { container } = show(lead, { dataModelFor: id => (id === 'dm' ? dataModelFor(items, lead) : undefined), focus })
    expect(container.querySelector('svg.data-model')).not.toBeNull()
    expect(container.querySelector('.figure-text')!.textContent).toBe('Each box is a data structure.')
    ;(container.querySelector('.entity') as SVGGElement).dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(focus).toHaveBeenCalledWith('q')
  })
})
