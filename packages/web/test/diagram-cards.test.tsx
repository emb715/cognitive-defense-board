import { ReactFlowProvider, type NodeProps } from '@xyflow/react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeAll, describe, expect, test, vi } from 'vitest'
import { DIAGRAM_CARDS } from '../../core/src/diagrams.ts'
import { sanitizeItem } from '../../core/src/sanitize.ts'
import { DIAGRAM_KINDS, type Change, type Item } from '../../core/src/types.ts'
import type { BoardView } from '../src/api.ts'
import { Canvas } from '../src/Canvas.tsx'
import { CardNode, NodeActionsContext, type ItemNode, type NodeActions } from '../src/nodes.tsx'

beforeAll(() => {
  // The canvas library measures its pane; jsdom has no layout.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

const actions = (extra: Partial<NodeActions> = {}): NodeActions => ({
  editingId: null, startEditing: vi.fn(), commit: vi.fn(), stopEditing: vi.fn(), resize: vi.fn(), place: vi.fn(), citations: {}, hand: vi.fn(), openCitation: vi.fn(), busy: new Set(),
  diagramFor: () => undefined, heatFor: () => undefined, impactFor: () => undefined, timelineFor: () => undefined, optionsFor: () => undefined, risksFor: () => undefined, dataModelFor: () => undefined,
  threatFor: () => undefined, contextFor: () => undefined, glossary: [], focus: vi.fn(), comments: {}, openComments: vi.fn(), toggleFold: vi.fn(), offerArea: vi.fn(),
  ...extra
})

const cardNode = (item: Item, a = actions()) => {
  const props = (it: Item) => ({ id: it.id, data: { item: it }, selected: false }) as unknown as NodeProps<ItemNode>
  const tree = (it: Item, now = a) => (
    <ReactFlowProvider>
      <NodeActionsContext.Provider value={now}>
        <CardNode {...props(it)} />
      </NodeActionsContext.Provider>
    </ReactFlowProvider>
  )
  const r = render(tree(item))
  return { ...r, again: (it: Item, now = actions()) => r.rerender(tree(it, now)) }
}

/** What the canvas would put down for a kind, as the store keeps it. */
const made = (kind: (typeof DIAGRAM_KINDS)[number], extra: Record<string, unknown> = {}) =>
  ({ ...sanitizeItem({ kind: 'card', by: 'you', diagram: kind, title: DIAGRAM_CARDS[kind].title, body: DIAGRAM_CARDS[kind].example, x: 0, y: 0, ...DIAGRAM_CARDS[kind].size, ...extra }), id: `d_${kind}`, z: 1, rev: 1 }) as Item

const SVG_CLASS = { flow: 'diagram', sequence: 'sequence', lifecycle: 'states', options: 'options', data: 'data-model', risk: 'risk-grid', threat: 'threat' } as const

describe('diagram cards you add', () => {
  test('each kind draws from its example body, labelled by kind, never "inferred"', () => {
    for (const kind of DIAGRAM_KINDS) {
      const { container, unmount } = cardNode(made(kind))
      expect(container.querySelector(`.card-figure svg.${SVG_CLASS[kind]}`), kind).not.toBeNull()
      expect(container.querySelector('.chip')!.textContent).toBe(DIAGRAM_CARDS[kind].label)
      expect(container.querySelector('.cite[data-inferred]'), kind).toBeNull()
      expect(container.querySelector('.diagram-hint'), kind).toBeNull()
      expect(container.querySelector('.diagram-format summary')!.textContent).toBe('Format')
      unmount()
    }
  })

  test('a card you made with a findings role is not labelled "inferred" either', () => {
    const { container } = cardNode({ ...made('lifecycle'), body: 'Draft → Review: submit', role: 'lifecycle', diagram: undefined } as Item)
    expect(container.querySelector('svg.states')).not.toBeNull()
    expect(container.querySelector('.cite[data-inferred]')).toBeNull()
  })

  test('editing the text redraws it; text that no longer reads shows with the format to follow', () => {
    const a = actions({ editingId: 'd_flow' })
    const item = made('flow')
    const { container, again } = cardNode(item, a)
    const box = container.querySelector('textarea')!
    expect(box.value).toBe(DIAGRAM_CARDS.flow.example)
    fireEvent.change(box, { target: { value: 'A -> B: one\nB -> C: two\nC -> D: three' } })
    fireEvent.blur(box)
    expect(a.commit).toHaveBeenCalledWith('d_flow', { body: 'A -> B: one\nB -> C: two\nC -> D: three' })

    // The board comes back with the new body: the drawing follows it.
    again({ ...item, body: 'A -> B: one\nB -> C: two\nC -> D: three' } as Item)
    const parts = () => [...container.querySelectorAll('svg.diagram .part-name')].map(n => n.textContent)
    expect(parts()).toEqual(['A', 'B', 'C', 'D'])
    expect(container.querySelector('.figure-text')!.textContent).toContain('3. C → D: three')

    // A line that can't be read is named; the rest still draws.
    again({ ...item, body: 'A -> B: one\nB ->' } as Item)
    expect(parts()).toEqual(['A', 'B'])
    expect(container.querySelector('.diagram-hint')!.textContent).toContain('Not drawn: “B ->”')

    // Nothing reads: the text, and the format it should follow.
    again({ ...item, body: 'just some words' } as Item)
    expect(container.querySelector('svg')).toBeNull()
    expect(container.querySelector('.card-body')!.textContent).toContain('just some words')
    expect(container.querySelector('.diagram-hint')!.textContent).toContain('Nothing to draw yet.')
    expect(container.querySelector('.diagram-hint code')!.textContent).toBe('Name: what it does')
  })
})

describe('the Add diagram menu', () => {
  const view: BoardView = { board: { id: 'b1', name: 'Scratch', layout: 'free', createdAt: 0, updatedAt: 0, rev: 1, items: [] }, history: { undo: [], redo: [] } as unknown as BoardView['history'], proposals: [], comments: [] }

  test('offers every kind, and each pick puts down one undoable card made by you with its example', async () => {
    const apply = vi.fn(async (_changes: Change[], _options?: { undoable?: boolean; label?: string }) => ({ ids: [] }))
    render(
      <ReactFlowProvider>
        <Canvas
          view={view} apply={apply} onUndo={vi.fn()} onRedo={vi.fn()} toast={vi.fn()} citations={{}} busy={new Set()} closedBook={false} standings={false}
          onHand={vi.fn()} onAsk={vi.fn()} openCitation={vi.fn()} touring={false} onTourEnd={vi.fn()} comments={{}} onComments={vi.fn()}
        />
      </ReactFlowProvider>
    )
    const toggle = screen.getByRole('button', { name: 'Add diagram' })
    for (const kind of DIAGRAM_KINDS) {
      fireEvent.click(toggle)
      const menu = screen.getByRole('menu', { name: 'Add diagram' })
      expect([...menu.querySelectorAll('[role=menuitem]')].length).toBe(DIAGRAM_KINDS.length)
      fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(`^${DIAGRAM_CARDS[kind].label}`) }))
      await waitFor(() => expect(screen.queryByRole('menu', { name: 'Add diagram' })).toBeNull())
    }
    expect(apply).toHaveBeenCalledTimes(DIAGRAM_KINDS.length)
    DIAGRAM_KINDS.forEach((kind, i) => {
      const [changes, options] = apply.mock.calls[i]!
      expect(changes).toHaveLength(1)
      const put = changes[0] as Extract<Change, { op: 'put' }>
      expect(put.op).toBe('put')
      expect(put.item).toMatchObject({ kind: 'card', by: 'you', diagram: kind, title: DIAGRAM_CARDS[kind].title, body: DIAGRAM_CARDS[kind].example, ...DIAGRAM_CARDS[kind].size })
      expect(options?.undoable).not.toBe(false)
      expect(options?.label).toBe(`New ${DIAGRAM_CARDS[kind].label.toLowerCase()} diagram`)
    })
  })
})
