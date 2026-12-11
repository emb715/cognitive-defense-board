import {
  Background,
  ConnectionMode,
  ControlButton,
  Controls,
  MiniMap,
  ReactFlow,
  getViewportForBounds,
  SelectionMode,
  useReactFlow,
  type Connection,
  type EdgeChangeset,
  type NodeChange,
  type NodeChangeset
} from '@xyflow/react'
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { Change, DiagramKind, Item, NoteColor } from '../../core/src/types.ts'
import { NOTE_COLORS } from '../../core/src/types.ts'
import type { BoardView, CitationInfo } from './api.ts'
import { Icon } from './icons.tsx'
import { withoutStandings, bounds, boxOfNode, CLIP_PREFIX, copySelection, groupAt, itemPosition, pasteChanges, shortId, toEdges, toNodes } from './model.ts'
import { DATA_MODEL_TITLE, HEAT_TITLE, IMPACT_TITLE, OPTIONS_TITLE, RISK_TITLE, TIMELINE_TITLE } from '../../core/src/diagrams.ts'
import { dataModelFor, flowDiagrams, heatFor, impactFor, optionsFor, risksFor, timelineFor } from './diagrams.tsx'
import { contextFor, threatFor } from './context-diagrams.tsx'
import { DIAGRAM_CARDS } from '../../core/src/diagrams.ts'
import { DiagramMenu, newDiagramCard } from './diagram-cards.tsx'
import { glossaryOf } from './glossary.tsx'
import { THREAT_TITLE } from '../../core/src/context-diagrams.ts'
import { CitePreviewLayer } from './cite-preview.tsx'
import { edgeTypes } from './edges.tsx'
import { NodeActionsContext, nodeTypes, type ItemNode, type NodeActions } from './nodes.tsx'
import { PinLayer } from './pins.tsx'
import type { Point } from '../../core/src/comments.ts'
import { tourStops } from './tour.ts'
import { routeWheel } from './wheel.ts'
import { TourBar } from './TourBar.tsx'
import { FilterBar } from './FilterBar.tsx'
import { areasOf, filterMatches, foldable, isFiltering, kindsOf, loadExpanded, saveExpanded, stepMatch, type BoardFilter } from './scan.ts'

export type Tool = 'select' | 'area' | 'pen' | 'comment'
type Apply = (changes: Change[], options?: { undoable?: boolean; label?: string }) => Promise<{ ids: string[] } | null>

type Props = {
  view: BoardView
  apply: Apply
  onUndo: () => void
  onRedo: () => void
  toast: (text: string, kind?: 'info' | 'error') => void
  citations: Record<string, CitationInfo>
  busy: Set<string>
  closedBook: boolean
  /** Readiness tracked: show defended / shaky marks and study cards. Off, the board only explains. */
  standings: boolean
  /** Move the view to this item; `n` changes to ask again for the same one. */
  focus?: { id: string; n: number } | null
  onHand: (id: string) => void
  onAsk: (ids: string[]) => void
  openCitation: (info: CitationInfo) => void
  /** A guided tour is running: the view steps through the board's sections. */
  touring: boolean
  onTourEnd: () => void
  /** Open comments per item, and opening an item's threads. */
  comments: Record<string, number>
  onComments: (id: string) => void
  /** Comment pins: the one whose thread is open, writing a new one, opening and moving one. */
  activePin?: string | null
  onPin?: (at: Point, text: string) => Promise<boolean>
  onOpenPin?: (thread: string) => void
  onMovePin?: (thread: string, at: Point) => void
}

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || Boolean(target.closest('dialog[open]')))

const SWATCH: Record<NoteColor, string> = {
  yellow: 'var(--note-yellow)',
  peach: 'var(--note-peach)',
  pink: 'var(--note-pink)',
  green: 'var(--note-green)',
  blue: 'var(--note-blue)',
  purple: 'var(--note-purple)'
}

export function Canvas({ view, apply, onUndo, onRedo, toast, citations, busy, closedBook, standings, focus, onHand, onAsk, openCitation, touring, onTourEnd, comments, onComments, activePin = null, onPin, onOpenPin, onMovePin }: Props) {
  const flow = useReactFlow()
  // The minimap is off unless asked for; the choice is remembered on this device.
  const [minimap, setMinimap] = useState(() => localStorage.getItem('cdb.minimap') === 'on')
  const toggleMinimap = () =>
    setMinimap(on => {
      localStorage.setItem('cdb.minimap', on ? 'off' : 'on')
      return !on
    })
  /**
   * A note or text just made with N or a double-click lives only here until its first edit commits
   * text. Then it is written once, so it is one undo step; left empty, nothing was written to undo or redo.
   */
  const [draft, setDraft] = useState<Item | null>(null)
  const items = useMemo(() => {
    const all = draft && !view.board.items.some(i => i.id === draft.id) ? [...view.board.items, draft] : view.board.items
    return standings ? all : withoutStandings(all)
  }, [view.board.items, draft, standings])
  const pins = useMemo(() => view.comments.filter(t => t.pin && !t.resolved), [view.comments])
  const pinsRef = useRef(pins)
  pinsRef.current = pins
  // Asked from outside (the Summary tab's section list, a pin's Go to it): bring that item or pin into view.
  useEffect(() => {
    if (!focus) return
    const pin = pinsRef.current.find(t => t.id === focus.id)?.pin
    if (pin) void flow.setCenter(pin.x, pin.y, { zoom: Math.max(flow.getZoom(), 1), duration: 300 })
    else void flow.fitView({ nodes: [{ id: focus.id }], padding: 0.15, maxZoom: 1, duration: 300 })
  }, [focus, flow])
  const itemMap = useMemo(() => new Map(items.map(item => [item.id, item])), [items])
  const diagrams = useMemo(() => flowDiagrams(items), [items])
  const impact = useMemo(() => new Map(items.filter(i => i.kind === 'card' && i.role === 'impact' && i.title === IMPACT_TITLE).map(i => [i.id, impactFor(items, i)])), [items])
  const strips = useMemo(() => new Map(items.filter(i => i.kind === 'card' && i.role === 'timeline' && i.title === TIMELINE_TITLE).map(i => [i.id, timelineFor(items, i)])), [items])
  const heat = useMemo(() => new Map(items.filter(i => i.kind === 'card' && i.role === 'area' && i.title === HEAT_TITLE).map(i => [i.id, heatFor(items, i)])), [items])
  const matrices = useMemo(() => new Map(items.filter(i => i.kind === 'card' && i.role === 'decision' && i.title === OPTIONS_TITLE).map(i => [i.id, optionsFor(items, i)])), [items])
  const riskGrids = useMemo(() => new Map(items.filter(i => i.kind === 'card' && i.role === 'risk' && i.title === RISK_TITLE).map(i => [i.id, risksFor(items, i)])), [items])
  const models = useMemo(() => new Map(items.filter(i => i.kind === 'card' && i.role === 'data' && i.title === DATA_MODEL_TITLE).map(i => [i.id, dataModelFor(items, i)])), [items])
  const threats = useMemo(() => new Map(items.filter(i => i.kind === 'card' && i.role === 'boundary' && i.title === THREAT_TITLE).map(i => [i.id, threatFor(items, i)])), [items])
  const contexts = useMemo(() => new Map(items.flatMap(i => (contextFor(i) ? [[i.id, contextFor(i)!] as const] : []))), [items])
  const glossary = useMemo(() => glossaryOf(items), [items])
  const [nodes, setNodes] = useState<ItemNode[]>([])
  const [selectedEdges, setSelectedEdges] = useState<Set<string>>(new Set())
  const [editingId, setEditingId] = useState<string | null>(null)
  const [tool, setTool] = useState<Tool>('select')
  /** Where a comment pin is being written with the Comment tool; null when none is. */
  const [pending, setPending] = useState<Point | null>(null)
  // Leaving the Comment tool drops a pin that was never written.
  useEffect(() => {
    if (tool !== 'comment') setPending(null)
  }, [tool])
  const [color, setColor] = useState<NoteColor>('yellow')
  const nodesRef = useRef(nodes)
  nodesRef.current = nodes
  const clipboard = useRef<Item[]>([])
  const wrapper = useRef<HTMLDivElement>(null)

  // Over a card, the wheel scrolls the card only when it has somewhere to scroll; else the board pans or zooms.
  useEffect(() => {
    const el = wrapper.current
    if (!el) return
    el.addEventListener('wheel', routeWheel, { capture: true, passive: true })
    return () => el.removeEventListener('wheel', routeWheel, { capture: true })
  }, [])

  /** A selection asked for before the board came back with the items in it (new, pasted). */
  const wantSelected = useRef<Set<string> | null>(null)

  // Rebuild nodes from the board, keeping what the canvas knows (selection, measured size).
  useEffect(() => {
    setNodes(previous => {
      const before = new Map(previous.map(n => [n.id, n]))
      const selected = wantSelected.current ?? new Set(previous.filter(n => n.selected).map(n => n.id))
      return toNodes(items, selected).map(node => ({ ...node, measured: before.get(node.id)?.measured }))
    })
    wantSelected.current = null
  }, [items])

  useEffect(() => {
    setEditingId(null)
    setDraft(null)
    setFilter({})
    setMatchAt(-1)
    setOffer(null)
    setPending(null)
    setExpanded(loadExpanded(localStorage, view.board.id))
    const timer = window.setTimeout(() => void flow.fitView({ padding: 0.15, maxZoom: 1, duration: 0 }), 60)
    return () => window.clearTimeout(timer)
  }, [view.board.id, flow])

  const commented = useMemo(() => new Set(Object.keys(comments)), [comments])
  const edges = useMemo(() => toEdges(items, nodes, selectedEdges, commented), [items, nodes, selectedEdges, commented])

  // --- filters and folds ----------------------------------------------------------------------

  /** Narrow the board to an area and/or a kind: matches stay lit, the rest dims. Never in test mode. */
  const [filter, setFilter] = useState<BoardFilter>({})
  /** The match the view was last moved to; −1 before the first Next. */
  const [matchAt, setMatchAt] = useState(-1)
  /** An area just picked on a diagram, offered as a filter. */
  const [offer, setOffer] = useState<string | null>(null)
  const areas = useMemo(() => areasOf(items), [items])
  const kinds = useMemo(() => kindsOf(items), [items])
  const filtering = isFiltering(filter) && !closedBook && !touring
  const matches = useMemo(() => (filtering ? filterMatches(items, filter) : []), [filtering, items, filter])
  const matchLit = useMemo(() => new Set(matches), [matches])
  const at = matchAt < matches.length ? matchAt : -1
  const changeFilter = useCallback((next: BoardFilter) => {
    setFilter(next)
    setMatchAt(-1)
    setOffer(null)
  }, [])
  const clearFilter = useCallback(() => changeFilter({}), [changeFilter])
  const dismissOffer = useCallback(() => setOffer(null), [])

  /** Long cards show their first lines until opened; which are open is remembered per board on this device. */
  const [expanded, setExpanded] = useState<Set<string>>(() => loadExpanded(localStorage, view.board.id))
  const drawn = useMemo(() => new Set([...diagrams.keys(), ...heat.keys(), ...impact.keys(), ...strips.keys(), ...matrices.keys(), ...riskGrids.keys(), ...models.keys(), ...threats.keys(), ...contexts.keys()]), [diagrams, heat, impact, strips, matrices, riskGrids, models, threats, contexts])
  // A diagram card you made shows its drawing, or its text with the format to follow: never folded.
  const folds = useMemo(() => new Set(items.filter(i => foldable(i, drawn.has(i.id) || (i.kind === 'card' && Boolean(i.diagram)))).map(i => i.id)), [items, drawn])
  const boardId = view.board.id
  const updateExpanded = useCallback(
    (change: (open: Set<string>) => Set<string>) =>
      setExpanded(open => {
        const next = change(open)
        saveExpanded(localStorage, boardId, next)
        return next
      }),
    [boardId]
  )
  const toggleFold = useCallback(
    (id: string) =>
      updateExpanded(open => {
        const next = new Set(open)
        if (!next.delete(id)) next.add(id)
        return next
      }),
    [updateExpanded]
  )
  const allOpen = folds.size > 0 && [...folds].every(id => expanded.has(id))
  const expandAll = useCallback(() => updateExpanded(open => new Set([...open, ...folds])), [updateExpanded, folds])
  const collapseAll = useCallback(() => updateExpanded(() => new Set()), [updateExpanded])

  // --- tour -----------------------------------------------------------------------------------

  const stops = useMemo(() => tourStops(items), [items])
  const stopsRef = useRef(stops)
  stopsRef.current = stops
  /** The stop, and a count of moves: every move re-centres, even onto the same stop. */
  const [stop, setStop] = useState({ index: 0, moves: 0 })
  const touringRef = useRef(touring)
  touringRef.current = touring
  const toured = useRef(false)
  /**
   * Show these nodes, animated unless motion is reduced. The viewport is set outright: fitView waits
   * for the nodes to change, and a re-centre (or the tour's dimming lifting) may change none.
   */
  const showNodes = useCallback(
    (ids: string[], maxZoom: number, padding: number) => {
      const rect = wrapper.current?.getBoundingClientRect()
      if (!rect || ids.length === 0) return
      const fit = getViewportForBounds(flow.getNodesBounds(ids), rect.width, rect.height, 0.05, maxZoom, padding)
      void flow.setViewport(fit, { duration: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : 500 })
    },
    [flow]
  )
  // Starting begins at the first stop; leaving shows the whole board again.
  useEffect(() => {
    if (touring) setStop(s => ({ index: 0, moves: s.moves + 1 }))
    else if (toured.current) showNodes(nodesRef.current.map(n => n.id), 1, 0.15)
    toured.current = touring
  }, [touring, showNodes])
  // Zoom only when the tour moves: panning in between, or the board changing, is left alone.
  useEffect(() => {
    const at = touringRef.current ? stopsRef.current[stop.index] : undefined
    if (at) showNodes([at.id], 1.25, 0.08)
  }, [stop, showNodes])
  // The board may change under a running tour: keep the place in range, and end it with nothing left.
  useEffect(() => {
    if (!touring) return
    if (stops.length === 0) onTourEnd()
    else if (stop.index >= stops.length) setStop(s => ({ index: stops.length - 1, moves: s.moves + 1 }))
  }, [touring, stops.length, stop.index, onTourEnd])
  const moveTour = useCallback((by: number) => setStop(s => ({ index: Math.max(0, Math.min(stopsRef.current.length - 1, s.index + by)), moves: s.moves + 1 })), [])
  const previousStop = useCallback(() => moveTour(-1), [moveTour])
  const nextStop = useCallback(() => moveTour(1), [moveTour])
  const current = touring ? stops[stop.index] : undefined
  const lit = useMemo(() => new Set(current?.focus ?? []), [current])
  /** What stays at full strength, and the class that marks it: the tour's stop, else a filter's matches. */
  const spotlight = current ? { ids: lit, className: 'is-tour-focus' } : filtering ? { ids: matchLit, className: 'is-match' } : null
  const shownNodes = useMemo(
    () =>
      nodes.map(n => {
        let node = n
        if (folds.has(n.id)) {
          // A folded card fits its first lines; an opened one grows to its text, over its neighbours.
          const open = expanded.has(n.id)
          node = {
            ...n,
            data: { ...n.data, fold: open ? 'full' : 'short' },
            height: undefined,
            style: { ...n.style, minHeight: open ? n.height : undefined },
            zIndex: open ? (n.zIndex ?? 0) + 100000 : n.zIndex
          }
        }
        return spotlight?.ids.has(n.id) ? { ...node, className: spotlight.className } : node
      }),
    [nodes, folds, expanded, spotlight?.ids, spotlight?.className]
  )
  const shownEdges = useMemo(
    () =>
      spotlight
        ? edges.map(e =>
            spotlight.ids.has(e.source) && spotlight.ids.has(e.target)
              ? { ...e, className: `${e.className ?? ''} ${spotlight.className}`.trim() }
              : e.type === 'cited'
                ? { ...e, data: { ...e.data, dimmed: true } }
                : e
          )
        : edges,
    [spotlight?.ids, spotlight?.className, edges]
  )
  const moveToMatch = (by: 1 | -1) => {
    const next = stepMatch(at, by, matches.length)
    setMatchAt(next)
    if (next >= 0) showNodes([matches[next]!], 1, 0.3)
  }
  const selectedIds = useMemo(() => nodes.filter(n => n.selected).map(n => n.id), [nodes])
  const selectedItems = selectedIds.map(id => itemMap.get(id)).filter((i): i is Item => Boolean(i))

  /** Select these; `afterWrite` when they arrive with the next board update (just created or pasted). */
  const select = useCallback((ids: string[], afterWrite = false) => {
    const wanted = new Set(ids)
    if (afterWrite) wantSelected.current = wanted
    setNodes(previous => previous.map(n => ({ ...n, selected: wanted.has(n.id) })))
    setSelectedEdges(new Set())
  }, [])

  // --- changes --------------------------------------------------------------------------------

  const onNodesChange = useCallback(
    (changeset: NodeChangeset<ItemNode>) => {
      const changes = [...changeset]
      setNodes(previous => {
        const byId = new Map(previous.map(n => [n.id, n]))
        const moving = new Set(changes.filter(c => c.type === 'position').map(c => c.id))
        const extra: NodeChange<ItemNode>[] = []
        for (const change of changes) {
          if (change.type !== 'position' || !change.position || !change.dragging) continue
          const node = byId.get(change.id)
          if (node?.type !== 'group') continue
          // A group carries its members with it.
          const dx = change.position.x - node.position.x
          const dy = change.position.y - node.position.y
          for (const item of items) {
            if (!('group' in item) || item.group !== change.id || moving.has(item.id)) continue
            const member = byId.get(item.id)
            if (member) extra.push({ type: 'position', id: item.id, position: { x: member.position.x + dx, y: member.position.y + dy }, dragging: true })
          }
        }
        // The changeset may be applied more than once in StrictMode; adding the same extras is idempotent.
        if (extra.length) changeset.add(extra)
        return changeset.applyTo(previous)
      })
    },
    [items]
  )

  const onEdgesChange = useCallback((changeset: EdgeChangeset) => {
    const changes = [...changeset]
    setSelectedEdges(previous => {
      const next = new Set(previous)
      for (const change of changes) {
        if (change.type === 'select') change.selected ? next.add(change.id) : next.delete(change.id)
      }
      return next
    })
  }, [])

  /** After a drag, write every position that changed, and who now belongs to which group. */
  const commitPositions = useCallback(() => {
    const groups = nodesRef.current.filter(n => n.type === 'group')
    const changes: Change[] = []
    for (const node of nodesRef.current) {
      const item = itemMap.get(node.id)
      if (!item || item.kind === 'arrow') continue
      const at = itemPosition(item, node.position)
      if (item.id === draft?.id) {
        // Not on the server yet: it moves locally and goes up with its text.
        setDraft(d => (d?.id === item.id ? ({ ...d, ...at } as Item) : d))
        continue
      }
      const fields: Record<string, unknown> = {}
      if (at.x !== item.x || at.y !== item.y) Object.assign(fields, at)
      if (Object.keys(fields).length > 0 && ['note', 'action', 'text', 'card'].includes(item.kind)) {
        const into = groupAt(boxOfNode(node)!, groups)
        const current = 'group' in item ? item.group : undefined
        if (into !== current) fields.group = into ?? ''
      }
      if (Object.keys(fields).length > 0) changes.push({ op: 'patch', id: node.id, fields })
    }
    if (changes.length > 0) void apply(changes, { label: 'Moved' })
  }, [apply, itemMap, draft])

  /** Write the draft with its first text as one "New note" step; dropped if the text is empty. */
  const commitDraft = useCallback(
    async (item: Item, fields: Record<string, unknown>) => {
      const text = 'text' in fields ? String(fields.text) : ''
      if (!text.trim()) return setDraft(null)
      const { z: _z, rev: _rev, ...data } = { ...item, ...fields } as Item
      await apply([{ op: 'put', item: { ...data, id: item.id } }], { label: item.kind === 'note' ? 'New note' : 'New text' })
      setDraft(d => (d?.id === item.id ? null : d))
    },
    [apply]
  )

  const actions: NodeActions = useMemo(
    () => ({
      editingId,
      startEditing: setEditingId,
      stopEditing: () => {
        setEditingId(null)
        if (draft?.id === editingId) setDraft(null)
      },
      commit: (id, fields) => {
        setEditingId(null)
        if (draft?.id === id) void commitDraft(draft, fields)
        else void apply([{ op: 'patch', id, fields }], { label: 'Edited' })
      },
      place: (id, placed) => void apply([{ op: 'patch', id, fields: { placed } }], { label: placed ? 'Moved a part' : 'Reset a drawing' }),
      resize: (id, box) => {
        if (draft?.id === id) setDraft({ ...draft, ...box } as Item)
        else void apply([{ op: 'patch', id, fields: box }], { label: 'Resized' })
      },
      citations,
      hand: onHand,
      openCitation,
      busy,
      diagramFor: id => diagrams.get(id),
      heatFor: id => heat.get(id),
      impactFor: id => impact.get(id),
      timelineFor: id => strips.get(id),
      optionsFor: id => matrices.get(id),
      risksFor: id => riskGrids.get(id),
      dataModelFor: id => models.get(id),
      threatFor: id => threats.get(id),
      contextFor: id => contexts.get(id),
      glossary,
      focus: id => void flow.fitView({ nodes: [{ id }], padding: 0.4, maxZoom: 1, duration: 300 }),
      comments,
      openComments: onComments,
      toggleFold,
      offerArea: area => {
        if (!closedBook) setOffer(area)
      }
    }),
    [apply, editingId, draft, commitDraft, citations, onHand, openCitation, busy, diagrams, heat, impact, strips, matrices, riskGrids, models, threats, contexts, glossary, flow, comments, onComments, toggleFold, closedBook]
  )

  // --- creating -------------------------------------------------------------------------------

  const centreOfView = () => {
    const rect = wrapper.current?.getBoundingClientRect()
    return flow.screenToFlowPosition({ x: (rect?.left ?? 0) + (rect?.width ?? 800) / 2, y: (rect?.top ?? 0) + (rect?.height ?? 600) / 2 })
  }

  /** Step down from a centre point until a box of this size there is clear of other items. */
  const clearSpot = (centre: { x: number; y: number }, size: { w: number; h: number }) => {
    const point = { ...centre }
    const others = nodesRef.current.filter(n => n.type !== 'group').map(n => boxOfNode(n)!)
    const clashes = () => others.some(b => point.x - size.w / 2 < b.x + b.w + 12 && b.x - 12 < point.x + size.w / 2 && point.y - size.h / 2 < b.y + b.h + 12 && b.y - 12 < point.y + size.h / 2)
    for (let tries = 0; tries < 12 && clashes(); tries += 1) point.y += size.h + 24
    return point
  }

  /** Start a draft note or text where asked, or in a clear spot near the centre of the view. */
  const create = useCallback(
    (kind: 'note' | 'text', at?: { x: number; y: number }) => {
      const point = { ...(at ?? centreOfView()) }
      const id = shortId()
      const size = kind === 'note' ? { w: 200, h: 120 } : { w: 160, h: 36 }
      // From the keyboard or toolbar: a clear spot near the centre.
      if (!at) Object.assign(point, clearSpot(point, size))
      const item =
        kind === 'note'
          ? { id, kind: 'note' as const, text: '', color, x: Math.round(point.x - 100), y: Math.round(point.y - 60), ...size }
          : { id, kind: 'text' as const, text: '', size: 'large' as const, x: Math.round(point.x - 80), y: Math.round(point.y - 18) }
      const groups = nodesRef.current.filter(n => n.type === 'group')
      const group = groupAt({ x: item.x, y: item.y, ...size }, groups)
      const z = Math.max(0, ...view.board.items.map(i => i.z)) + 1
      select([id], true)
      setDraft({ ...item, ...(group ? { group } : {}), z, rev: 0 } as Item)
      setEditingId(id)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [color, select, view.board.items]
  )

  /** The Add diagram menu, and the card a pick drops at the centre of the view, ready to draw. */
  const [diagramMenu, setDiagramMenu] = useState(false)
  const closeDiagramMenu = useCallback(() => setDiagramMenu(false), [])
  const addDiagram = async (kind: DiagramKind) => {
    setDiagramMenu(false)
    const id = shortId()
    const card = newDiagramCard(kind, clearSpot(centreOfView(), DIAGRAM_CARDS[kind].size))
    const group = groupAt(card, nodesRef.current.filter(n => n.type === 'group'))
    const done = await apply([{ op: 'put', item: { ...card, id, ...(group ? { group } : {}) } }], { label: `New ${DIAGRAM_CARDS[kind].label.toLowerCase()} diagram` })
    if (done) select([id], true)
  }

  const onDoubleClick = (event: React.MouseEvent) => {
    if (tool !== 'select' && tool !== 'area') return
    // Nodes sit inside the pane: a double-click on one edits it (onNodeDoubleClick), it makes no note.
    if (!(event.target instanceof Element) || !event.target.closest('.react-flow__pane') || event.target.closest('.react-flow__node')) return
    create('note', flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }))
  }

  const onConnect = useCallback(
    (connection: Connection) => {
      if (!connection.source || !connection.target || connection.source === connection.target) return
      void apply([{ op: 'put', item: { kind: 'arrow', from: connection.source, to: connection.target } }], { label: 'New arrow' })
    },
    [apply]
  )

  // --- selection actions ----------------------------------------------------------------------

  const removeSelection = useCallback(() => {
    const ids = [...nodesRef.current.filter(n => n.selected).map(n => n.id), ...selectedEdges]
    if (ids.length === 0) return
    void apply(ids.map(id => ({ op: 'del' as const, id })), { label: 'Deleted' })
    setSelectedEdges(new Set())
  }, [apply, selectedEdges])

  const groupSelection = async () => {
    const members = nodesRef.current.filter(n => n.selected && ['note', 'action', 'text', 'card'].includes(n.type ?? ''))
    const box = bounds(members.map(n => boxOfNode(n)!))
    if (!box || members.length === 0) return toast('Select notes to group first.')
    const id = shortId()
    const done = await apply(
      [
        { op: 'put', item: { id, kind: 'group', title: 'Group', x: box.x - 24, y: box.y - 64, w: box.w + 48, h: box.h + 88 } },
        ...members.map(m => ({ op: 'patch' as const, id: m.id, fields: { group: id } }))
      ],
      { label: 'Grouped' }
    )
    if (done) {
      select([id], true)
      setEditingId(id)
    }
  }

  const recolor = (next: NoteColor) => {
    setColor(next)
    const changes: Change[] = selectedItems
      .filter(i => i.kind === 'note' || i.kind === 'group')
      .map(i => ({ op: 'patch', id: i.id, fields: { color: next } }))
    if (changes.length) void apply(changes, { label: 'Colour' })
  }

  /** Turn notes into action items and back. Same id, so arrows and results stay attached. */
  const toggleAction = () => {
    const targets = selectedItems.filter(i => i.kind === 'note' || i.kind === 'action')
    if (targets.length === 0) return
    const makeAction = targets.some(i => i.kind === 'note')
    const changes: Change[] = targets.map(item => {
      const { z: _z, rev: _r, ...data } = item as Item & { kind: 'note' | 'action' }
      const base = { id: item.id, text: data.text, x: data.x, y: data.y, w: data.w, h: data.h, group: data.group }
      return { op: 'put', item: makeAction ? { ...base, kind: 'action' } : { ...base, kind: 'note', color } }
    })
    void apply(changes, { label: makeAction ? 'Made action items' : 'Made notes' })
  }

  const copy = () => {
    const ids = new Set(nodesRef.current.filter(n => n.selected).map(n => n.id))
    clipboard.current = copySelection(items, ids)
    return clipboard.current
  }

  const paste = useCallback(
    async (clip: Item[], offset = { x: 40, y: 40 }) => {
      if (clip.length === 0) return
      const { changes, ids } = pasteChanges(clip, offset, shortId)
      const done = await apply(changes, { label: 'Pasted' })
      if (done) select(ids, true)
    },
    [apply, select]
  )

  // System clipboard: copy and paste events need no permission prompt.
  useEffect(() => {
    const onCopy = (event: ClipboardEvent) => {
      if (isTyping(event.target) || nodesRef.current.every(n => !n.selected)) return
      const clip = copy()
      event.clipboardData?.setData('text/plain', CLIP_PREFIX + JSON.stringify(clip))
      event.preventDefault()
    }
    const onPaste = (event: ClipboardEvent) => {
      if (isTyping(event.target)) return
      const text = event.clipboardData?.getData('text/plain') ?? ''
      event.preventDefault()
      if (text.startsWith(CLIP_PREFIX)) {
        try {
          void paste(JSON.parse(text.slice(CLIP_PREFIX.length)) as Item[])
        } catch {
          toast('That clipboard content could not be read.', 'error')
        }
      } else if (text.trim()) {
        // Plain text becomes a note per line, up to 20.
        const at = centreOfView()
        const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean).slice(0, 20)
        const changes: Change[] = lines.map((line, i) => ({
          op: 'put',
          item: { kind: 'note', text: line, color, x: Math.round(at.x - 100 + (i % 4) * 224), y: Math.round(at.y - 60 + Math.floor(i / 4) * 144), w: 200, h: 120 }
        }))
        void apply(changes, { label: 'Pasted text' })
      }
    }
    document.addEventListener('copy', onCopy)
    document.addEventListener('paste', onPaste)
    return () => {
      document.removeEventListener('copy', onCopy)
      document.removeEventListener('paste', onPaste)
    }
  })

  // --- keys -----------------------------------------------------------------------------------

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isTyping(event.target) || editingId) return
      const mod = event.metaKey || event.ctrlKey
      const key = event.key.toLowerCase()
      if (mod && key === 'z') {
        event.preventDefault()
        event.shiftKey ? onRedo() : onUndo()
      } else if (mod && key === 'y') {
        event.preventDefault()
        onRedo()
      } else if (mod && key === 'd') {
        event.preventDefault()
        void paste(copy())
      } else if (mod && key === 'a') {
        event.preventDefault()
        select(nodesRef.current.map(n => n.id))
      } else if (mod && key === 'g') {
        event.preventDefault()
        void groupSelection()
      } else if (mod) {
        return
      } else if (key === 'backspace' || key === 'delete') {
        event.preventDefault()
        removeSelection()
      } else if (key === 'enter') {
        const last = nodesRef.current.filter(n => n.selected && n.type !== 'stroke').at(-1)
        if (last) {
          event.preventDefault()
          // A folded card opens first; Enter again edits it.
          if (folds.has(last.id) && !expanded.has(last.id)) toggleFold(last.id)
          else setEditingId(last.id)
        }
      } else if (key === 'n') {
        event.preventDefault()
        create('note')
      } else if (key === 't') {
        event.preventDefault()
        create('text')
      } else if (key === 'p') {
        setTool(t => (t === 'pen' ? 'select' : 'pen'))
      } else if (key === 'l') {
        setTool(t => (t === 'area' ? 'select' : 'area'))
      } else if (key === 'c' && onPin) {
        setTool(t => (t === 'comment' ? 'select' : 'comment'))
      } else if (key === 'escape' && pending) {
        setPending(null)
      } else if (key === 'escape' || key === 'v') {
        setTool('select')
        if (key === 'escape') select([])
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // --- pen --------------------------------------------------------------------------------------

  // Points live in a ref so fast moves between renders are never lost; state only draws the line.
  const [ink, setInk] = useState<Array<{ x: number; y: number }>>([])
  const inkPoints = useRef<Array<{ x: number; y: number }> | null>(null)
  const penOrigin = useRef<DOMRect | null>(null)
  const onPenDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId)
    penOrigin.current = event.currentTarget.getBoundingClientRect()
    inkPoints.current = [{ x: event.clientX, y: event.clientY }]
    setInk(inkPoints.current)
  }
  const onPenMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const points = inkPoints.current
    if (!points) return
    const last = points.at(-1)!
    if (Math.hypot(event.clientX - last.x, event.clientY - last.y) < 3) return
    inkPoints.current = [...points, { x: event.clientX, y: event.clientY }]
    setInk(inkPoints.current)
  }
  const onPenUp = (event: ReactPointerEvent<SVGSVGElement>) => {
    const raw = inkPoints.current ?? []
    inkPoints.current = null
    const last = raw.at(-1)
    if (last && (last.x !== event.clientX || last.y !== event.clientY)) raw.push({ x: event.clientX, y: event.clientY })
    const points = raw.map(p => flow.screenToFlowPosition(p))
    setInk([])
    if (points.length < 2) return
    const origin = points[0]!
    const flat = points.flatMap(p => [Math.round(p.x - origin.x), Math.round(p.y - origin.y)])
    if (flat.length < 4) return
    void apply([{ op: 'put', item: { kind: 'stroke', x: Math.round(origin.x), y: Math.round(origin.y), points: flat, color: 'ink', width: 3 } }], { label: 'Drew' })
  }
  const inkPath = (() => {
    const o = penOrigin.current
    if (!o || ink.length === 0) return ''
    return ink.map((p, i) => `${i ? 'L' : 'M'}${p.x - o.left} ${p.y - o.top}`).join(' ')
  })()

  // --- render ---------------------------------------------------------------------------------

  const hasNotes = selectedItems.some(i => i.kind === 'note' || i.kind === 'action')
  return (
    <NodeActionsContext.Provider value={actions}>
      <div className={`canvas${closedBook ? ' closed-book' : ''}`} data-tool={tool} data-touring={current ? '' : undefined} data-filtering={filtering ? '' : undefined} ref={wrapper} onDoubleClick={onDoubleClick}>
        <ReactFlow
          nodes={shownNodes}
          edges={shownEdges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onNodeDragStop={commitPositions}
          onSelectionDragStop={commitPositions}
          onConnect={onConnect}
          onPaneClick={event => {
            if (tool === 'comment') setPending(flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }))
          }}
          onNodeClick={(_, node) => {
            if (tool !== 'comment') return
            setPending(null)
            onComments(node.id)
          }}
          onEdgeClick={(_, edge) => {
            if (tool !== 'comment') return
            setPending(null)
            onComments(edge.id)
          }}
          onNodeDoubleClick={(_, node) => node.type !== 'stroke' && setEditingId(node.id)}
          onEdgeDoubleClick={(_, edge) => {
            const arrow = itemMap.get(edge.id)
            if (arrow?.kind !== 'arrow') return
            const label = window.prompt('Arrow label', arrow.label ?? '')
            if (label !== null) void apply([{ op: 'patch', id: edge.id, fields: { label } }], { label: 'Arrow label' })
          }}
          connectionMode={ConnectionMode.Loose}
          deleteKeyCode={null}
          selectionKeyCode="Shift"
          multiSelectionKeyCode={['Meta', 'Control']}
          selectionOnDrag={tool === 'area'}
          panOnDrag={tool === 'select' || tool === 'comment'}
          nodesDraggable={tool !== 'comment'}
          selectionMode={SelectionMode.Partial}
          zoomOnDoubleClick={false}
          panOnScroll
          zoomOnPinch
          minZoom={0.05}
          maxZoom={3}
          elevateNodesOnSelect={false}
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={24} size={1.5} />
          <Controls showInteractive={false} position="bottom-left">
            <ControlButton onClick={toggleMinimap} title={minimap ? 'Hide the minimap' : 'Show the minimap'} aria-label={minimap ? 'Hide the minimap' : 'Show the minimap'} aria-pressed={minimap}>
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 3.5 5.5 2l5 1.5 4-1.5v10.5l-4 1.5-5-1.5-4 1.5zM5.5 2v10.5M10.5 3.5V14" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" /></svg>
            </ControlButton>
          </Controls>
          {minimap && <MiniMap pannable zoomable position="bottom-right" />}
        </ReactFlow>

        {tool === 'pen' && (
          <svg className="pen-layer" onPointerDown={onPenDown} onPointerMove={onPenMove} onPointerUp={onPenUp} onPointerCancel={() => { inkPoints.current = null; setInk([]) }}>
            <path d={inkPath} strokeWidth={3} />
          </svg>
        )}

        {!current && onPin && (
          <PinLayer
            pins={pins}
            pending={pending}
            active={activePin}
            onOpen={id => onOpenPin?.(id)}
            onMove={(id, at) => onMovePin?.(id, at)}
            onSend={async text => {
              const kept = pending ? await onPin(pending, text) : false
              if (kept) setPending(null)
              return kept
            }}
            onCancel={() => setPending(null)}
          />
        )}

        {items.length === 0 && (
          <div className="empty">
            <h1>An empty board</h1>
            <p>Double-click anywhere or press <span className="kbd">N</span> for a note.</p>
          </div>
        )}

        {current && (
          <TourBar title={current.title} index={stop.index} count={stops.length} onPrevious={previousStop} onNext={nextStop} onExit={onTourEnd} />
        )}

        {!current && !closedBook && (areas.length > 0 || kinds.length > 0 || folds.size > 0) && (
          <FilterBar
            areas={areas}
            kinds={kinds}
            filter={filter}
            onChange={changeFilter}
            count={matches.length}
            at={at}
            onPrevious={() => moveToMatch(-1)}
            onNext={() => moveToMatch(1)}
            onClear={clearFilter}
            offer={offer}
            onDismissOffer={dismissOffer}
            folds={folds.size > 0 ? { open: allOpen, onExpandAll: expandAll, onCollapseAll: collapseAll } : undefined}
          />
        )}

        {!current && <div className="bar" data-floating role="toolbar" aria-label="Board tools">
          <div className="bar-group">
            <button className="icon-btn" aria-pressed={tool === 'select'} title="Select and pan (V)" onClick={() => setTool('select')}>
              <Icon name="pointer" />
            </button>
            <button className="icon-btn" aria-pressed={tool === 'area'} title="Select an area (L, or Shift-drag)" onClick={() => setTool(t => (t === 'area' ? 'select' : 'area'))}>
              <Icon name="area" />
            </button>
            <button className="icon-btn" aria-pressed={tool === 'pen'} title="Pen (P)" onClick={() => setTool(t => (t === 'pen' ? 'select' : 'pen'))}>
              <Icon name="pen" />
            </button>
            {onPin && (
              <button
                className="icon-btn"
                aria-pressed={tool === 'comment'}
                aria-label="Comment"
                title="Comment (C): click an item to comment on it, or anywhere else to drop a pin"
                onClick={() => setTool(t => (t === 'comment' ? 'select' : 'comment'))}
              >
                <Icon name="comment" />
              </button>
            )}
          </div>
          <div className="bar-divider" />
          <div className="bar-group">
            <button className="icon-btn" title="New note (N, or double-click)" onClick={() => create('note')}>
              <Icon name="note" />
            </button>
            <button className="icon-btn" title="Text (T)" onClick={() => create('text')}>
              <Icon name="text" />
            </button>
            <button
              className="icon-btn"
              title="Add diagram"
              aria-label="Add diagram"
              aria-haspopup="menu"
              aria-expanded={diagramMenu}
              data-diagram-menu-toggle
              onClick={() => setDiagramMenu(open => !open)}
            >
              <Icon name="diagram" />
            </button>
          </div>
          <div className="bar-divider" />
          <div className="swatch-set" role="radiogroup" aria-label="Note colour">
            {NOTE_COLORS.map(c => (
              <button
                key={c}
                className="swatch"
                role="radio"
                aria-checked={color === c}
                aria-label={c}
                title={c}
                style={{ background: SWATCH[c] }}
                onClick={() => recolor(c)}
              />
            ))}
          </div>
          {selectedIds.length > 0 && (
            <>
              <div className="bar-divider" />
              <div className="bar-group">
                {hasNotes && (
                  <button className="btn" data-size="sm" onClick={toggleAction} title="Turn notes into action items and back">
                    {selectedItems.some(i => i.kind === 'note') ? 'Make action item' : 'Make note'}
                  </button>
                )}
                <button className="btn" data-size="sm" onClick={() => void groupSelection()} title="Group (Cmd G)">
                  Group
                </button>
                <button className="btn" data-size="sm" onClick={() => onAsk(selectedIds)} title="Ask Claude a question about what you selected">
                  Ask about this
                </button>
                <button className="icon-btn" title="Duplicate (Cmd D)" onClick={() => void paste(copy())}>
                  <Icon name="copy" />
                </button>
                <button className="icon-btn" title="Delete (Backspace)" onClick={removeSelection}>
                  <Icon name="trash" />
                </button>
              </div>
            </>
          )}
        </div>}
        {!current && diagramMenu && <DiagramMenu onPick={kind => void addDiagram(kind)} onClose={closeDiagramMenu} />}
        <CitePreviewLayer off={closedBook} />
      </div>
    </NodeActionsContext.Provider>
  )
}
