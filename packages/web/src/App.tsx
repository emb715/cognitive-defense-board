import { ReactFlowProvider } from '@xyflow/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Change, Layout, Proposal } from '../../core/src/types.ts'
import { api, watchChanges, type BoardSummary, type BoardView, type ChangeSummary, type CitationInfo, type Job, type Work } from './api.ts'
import { Canvas } from './Canvas.tsx'
import { BriefPage } from './brief.tsx'
import { ChangePage, ChangesList, ExplainChangeDialog } from './changes.tsx'
import { commentCounts, CommentsPanel } from './comments.tsx'
import { DefensePanel } from './defense.tsx'
import { SummaryPanel } from './summary.tsx'
import { Icon } from './icons.tsx'
import { AppearanceMenu, applyAppearance, loadAppearance, saveAppearance, type Appearance } from './appearance.tsx'
import { JobStrip } from './jobs.tsx'
import { AskDialog, BoardMenu, NewMenu, PlanDialog, ProposalsPanel, useDismiss } from './Panels.tsx'
import { tourStops } from './tour.ts'

type Route = { kind: 'board'; id: string } | { kind: 'change'; id: string } | { kind: 'brief'; id: string } | { kind: 'changes' } | { kind: 'home' }

function parseRoute(): Route {
  const brief = /^#\/change\/([A-Za-z0-9_-]+)\/brief/.exec(location.hash)
  if (brief) return { kind: 'brief', id: brief[1]! }
  const m = /^#\/(board|change)\/([A-Za-z0-9_-]+)/.exec(location.hash)
  if (m) return { kind: m[1] as 'board' | 'change', id: m[2]! }
  if (location.hash.startsWith('#/changes')) return { kind: 'changes' }
  return { kind: 'home' }
}

const hashOf = (route: Route) =>
  route.kind === 'board' || route.kind === 'change' ? `#/${route.kind}/${route.id}` : route.kind === 'brief' ? `#/change/${route.id}/brief` : route.kind === 'changes' ? '#/changes' : ''

/** The side panel's widths: 25% wider than it used to be by default, never narrower than its content needs. */
const PANEL_DEFAULT = 425
const PANEL_MIN = 320

export function App() {
  const [route, setRoute] = useState<Route>(parseRoute)
  const [boards, setBoards] = useState<BoardSummary[]>([])
  const [changes, setChanges] = useState<ChangeSummary[]>([])
  const [view, setView] = useState<BoardView | null>(null)
  const [citations, setCitations] = useState<Record<string, CitationInfo>>({})
  const [linked, setLinked] = useState<Work | null>(null)
  const [jobs, setJobs] = useState<Job[]>([])
  const [menu, setMenu] = useState(false)
  const [newMenu, setNewMenu] = useState(false)
  const boardsButton = useRef<HTMLButtonElement>(null)
  const newButton = useRef<HTMLButtonElement>(null)
  // Stable, so a menu's outside-click listener isn't re-registered on every render.
  const closeMenu = useCallback(() => setMenu(false), [])
  const closeNewMenu = useCallback(() => setNewMenu(false), [])
  const [appearance, setAppearance] = useState<Appearance>(loadAppearance)
  const [appearanceMenu, setAppearanceMenu] = useState(false)
  const appearanceButton = useRef<HTMLButtonElement>(null)
  const closeAppearanceMenu = useCallback(() => setAppearanceMenu(false), [])
  const changeAppearance = useCallback((next: Appearance) => {
    setAppearance(next)
    saveAppearance(next)
    applyAppearance(next)
  }, [])
  const exportButton = useRef<HTMLButtonElement>(null)
  const exportMenuRef = useRef<HTMLDivElement>(null)
  const closeExportMenu = useCallback(() => setExportMenu(false), [])
  const [exportMenu, setExportMenu] = useState(false)
  const [planOpen, setPlanOpen] = useState(false)
  const [changeOpen, setChangeOpen] = useState(false)
  const [ask, setAsk] = useState<string[] | null>(null)
  const [panel, setPanel] = useState<'summary' | 'suggestions' | 'defense' | 'comments' | null>('suggestions')
  /** Readiness tracked for the linked change: grades show only when it is on. */
  const [readiness, setReadinessState] = useState(false)
  /** Sections the Summary tab asked the canvas to show. */
  const [focus, setFocus] = useState<{ id: string; n: number } | null>(null)
  /** The item whose comment threads the Comments tab shows; null for all of them. */
  const [commentFocus, setCommentFocus] = useState<string | null>(null)
  /** The pinned thread last opened from the board: marked in the Comments tab and on its pin. */
  const [openPin, setOpenPin] = useState<string | null>(null)
  /** Test mode: on only when you ask for it. While on, the board's answers are hidden. */
  const [testing, setTesting] = useState(false)
  /** A guided tour of the board's sections. Never while testing: the board is closed then. */
  const [touring, setTouring] = useState(false)
  const endTour = useCallback(() => setTouring(false), [])
  const [refreshKey, setRefreshKey] = useState(0)
  const [toast, setToast] = useState<{ text: string; kind: 'info' | 'error' } | null>(null)
  const toastTimer = useRef<number | undefined>(undefined)
  const busy = useRef(0)
  const boardId = route.kind === 'board' ? route.id : null

  const say = useCallback((text: string, kind: 'info' | 'error' = 'info') => {
    setToast({ text, kind })
    window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(null), kind === 'error' ? 6000 : 3000)
  }, [])
  const fail = useCallback((text: string) => say(text, 'error'), [say])
  const [loadingDemo, setLoadingDemo] = useState(false)
  // The side panel's width: dragged from its left edge, remembered on this device.
  const [panelWidth, setPanelWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem('cdb.panelWidth'))
      return saved >= PANEL_MIN ? saved : PANEL_DEFAULT
    } catch {
      return PANEL_DEFAULT
    }
  })
  const resizePanel = useCallback((width: number) => {
    const next = Math.round(Math.min(Math.max(width, PANEL_MIN), Math.max(PANEL_MIN, window.innerWidth * 0.6)))
    setPanelWidth(next)
    try {
      localStorage.setItem('cdb.panelWidth', String(next))
    } catch {
      // Not remembered on this device; the width still applies now.
    }
  }, [])
  const startPanelResize = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    const right = (event.currentTarget.parentElement as HTMLElement).getBoundingClientRect().right
    const move = (e: PointerEvent) => resizePanel(right - e.clientX)
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      document.body.style.cursor = ''
    }
    document.body.style.cursor = 'col-resize'
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  useDismiss(exportMenuRef, exportButton, closeExportMenu)

  const go = useCallback((next: Route) => {
    location.hash = hashOf(next)
    setRoute(next)
    setMenu(false)
  }, [])

  useEffect(() => {
    const onHash = () => setRoute(parseRoute())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  const refresh = useCallback(async () => {
    try {
      const [list, changeList] = await Promise.all([api.boards(), api.changes()])
      setBoards(list)
      setChanges(changeList)
      if (boardId) {
        const [v, c, j] = await Promise.all([api.board(boardId), api.citations(boardId), api.jobs({ board: boardId })])
        setView(v)
        setCitations(c.citations)
        setLinked(c.change)
        setJobs(j)
      } else {
        setView(null)
        if (route.kind === 'home') {
          if (list[0]) go({ kind: 'board', id: list[0].id })
          else if (changeList[0]) go({ kind: 'changes' })
        }
      }
      setRefreshKey(k => k + 1)
    } catch (error) {
      say(error instanceof Error ? error.message : String(error), 'error')
      if (boardId) go({ kind: 'home' })
    }
  }, [boardId, route.kind, go, say])

  useEffect(() => void refresh(), [refresh])
  // A chat's MCP server and background jobs write to the same database: follow them live.
  useEffect(() => watchChanges(() => busy.current === 0 && void refresh()), [refresh])
  useEffect(() => {
    setTesting(false)
    setTouring(false)
    setCommentFocus(null)
    setOpenPin(null)
    setPanel(p => (p === 'defense' || p === 'summary' ? 'suggestions' : p))
  }, [boardId])
  // A test hides the board's answers; a tour shows them, so starting a test ends the tour.
  useEffect(() => {
    if (testing) setTouring(false)
  }, [testing])
  // Whether the linked change tracks readiness; follows the page's refreshes.
  useEffect(() => {
    if (!linked) return setReadinessState(false)
    let live = true
    void api.defense(linked.id).then(s => live && setReadinessState(s.enabled), () => {})
    return () => {
      live = false
    }
  }, [linked, refreshKey])
  const changeReadiness = useCallback(
    async (on: boolean) => {
      if (!linked) return
      setReadinessState(on)
      if (!on) {
        setTesting(false)
      }
      try {
        await api.setReadiness(linked.id, on)
      } catch (e) {
        setReadinessState(!on)
        fail(e instanceof Error ? e.message : String(e))
      }
    },
    [linked, fail]
  )
  // Esc leaves test mode from anywhere on the page.
  useEffect(() => {
    if (!testing) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setTesting(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [testing])
  // A board that explains a change opens on Defense (where an unfinished drill picks up again),
  // unless suggestions are waiting.
  const openedOn = useRef<string | null>(null)
  useEffect(() => {
    if (!boardId || !view || view.board.id !== boardId || openedOn.current === boardId) return
    openedOn.current = boardId
    const waiting = view.proposals.some(p => p.items.some(i => i.state === 'pending'))
    if (linked && !waiting) setPanel(p => (p === null ? p : 'summary'))
  }, [boardId, view, linked])

  /** Run one API call that returns the board, and show what came back. */
  const run = useCallback(
    async <T extends Partial<BoardView>>(work: () => Promise<T>): Promise<T | null> => {
      busy.current += 1
      try {
        const result = await work()
        if (result.board && result.board.id === boardId) setView(v => ({ ...(v as BoardView), ...result }) as BoardView)
        return result
      } catch (error) {
        say(error instanceof Error ? error.message : String(error), 'error')
        if (boardId) setView(await api.board(boardId).catch(() => null))
        return null
      } finally {
        busy.current -= 1
      }
    },
    [boardId, say]
  )

  const apply = useCallback(
    (changes: Change[], options?: { undoable?: boolean; label?: string }) => (boardId ? run(() => api.apply(boardId, changes, options)) : Promise.resolve(null)),
    [boardId, run]
  )
  const undo = useCallback(async () => {
    if (!boardId) return
    const r = await run(() => api.undo(boardId))
    if (r?.skipped) say(`${r.skipped} item${r.skipped > 1 ? 's were' : ' was'} changed since, so ${r.skipped > 1 ? 'they were' : 'it was'} left as is.`)
  }, [boardId, run, say])
  const redo = useCallback(async () => {
    if (boardId) await run(() => api.redo(boardId))
  }, [boardId, run])

  /** Start background work and show it at once; the event stream keeps it current. */
  const startJob = useCallback(
    async (work: () => Promise<Job>) => {
      try {
        const job = await work()
        setJobs(j => [job, ...j.filter(x => x.id !== job.id)])
      } catch (error) {
        fail(error instanceof Error ? error.message : String(error))
      }
    },
    [fail]
  )

  const openCitation = useCallback(
    (c: CitationInfo) => {
      if (c.href?.startsWith('https://')) window.open(c.href, '_blank', 'noopener,noreferrer')
      else if (c.href?.startsWith('#/')) location.hash = c.href
      else if (c.open) void navigator.clipboard.writeText(c.open).then(() => say(`Copied: ${c.open}`), () => say(c.open!))
    },
    [say]
  )
  const onHand = useCallback((id: string) => boardId && void startJob(() => api.hand(boardId, id)), [boardId, startJob])
  // An agent answering a comment works in the thread, not on the item: the item stays free.
  const busyItems = useMemo(() => new Set(jobs.filter(j => j.state === 'running' && j.item && j.kind !== 'comment').map(j => j.item!)), [jobs])
  const answering = useMemo(() => new Set(jobs.filter(j => j.state === 'running' && j.kind === 'comment' && j.thread).map(j => j.thread!)), [jobs])
  const counts = useMemo(() => commentCounts(view?.comments ?? []), [view?.comments])
  const openComments = useCallback((id: string) => {
    setCommentFocus(id)
    setOpenPin(null)
    setPanel('comments')
  }, [])
  const openPinThread = useCallback((thread: string) => {
    setCommentFocus(null)
    setOpenPin(thread)
    setPanel('comments')
  }, [])
  /** Write a comment or reply, show the board with it, and show the job if it asked @claude. True when kept. */
  const writeComment = async (work: () => Promise<{ thread: unknown; job?: Job }>) => {
    const done = await run(async () => {
      const { job } = await work()
      if (job) setJobs(j => [job, ...j.filter(x => x.id !== job.id)])
      return boardId ? api.board(boardId) : {}
    })
    return done !== null
  }

  const newBoard = async () => {
    const created = await run(() => api.create('Untitled board'))
    if (created?.board) go({ kind: 'board', id: created.board.id })
  }
  const loadDemo = async () => {
    setLoadingDemo(true)
    try {
      const { board } = await api.demo()
      go({ kind: 'board', id: board })
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e))
    } finally {
      setLoadingDemo(false)
    }
  }
  const planBoard = async (description: string, layout: Layout | undefined, signal: AbortSignal) => {
    const created = await api.fromPlan(description, layout, signal)
    setPlanOpen(false)
    go({ kind: 'board', id: created.board.id })
  }
  const deleteBoard = async () => {
    if (!view || !window.confirm(`Delete "${view.board.name}"? This can't be undone.`)) return
    await run(() => api.remove(view.board.id).then(() => ({})))
    setMenu(false)
    const next = boards.find(b => b.id !== view.board.id)
    go(next ? { kind: 'board', id: next.id } : { kind: 'home' })
  }
  const rename = async (name: string) => {
    if (view && name.trim() && name !== view.board.name) await run(() => api.rename(view.board.id, name))
  }
  const decide = async (work: () => Promise<unknown>) => {
    await run(async () => {
      await work()
      return boardId ? api.board(boardId) : {}
    })
  }
  const acceptAll = async (proposal: Proposal) => {
    for (const item of proposal.items.filter(i => i.state === 'pending')) await decide(() => api.accept(item.id))
  }

  const pending = view?.proposals.reduce((n, p) => n + p.items.filter(i => i.state === 'pending').length, 0) ?? 0
  const routeRunning = jobs.some(j => j.kind === 'route' && j.state === 'running')
  const canTour = useMemo(() => (view ? tourStops(view.board.items).length > 0 : false), [view])
  // The route is for plan boards: on a board that explains a finished change, there's nothing to run.
  const hasRoute = !linked && Boolean(view?.board.items.some(i => i.kind === 'group') && view.board.items.some(i => i.kind === 'action' && !i.done))

  if (!api.hasToken()) {
    return (
      <div className="empty">
        <h1>Open this page from the board server</h1>
        <p>
          Run <span className="kbd">npm run serve</span> and open the address it prints.
        </p>
      </div>
    )
  }

  return (
    <div className="app">
      <header className="bar" style={{ position: 'relative' }}>
        <button ref={boardsButton} className="btn" data-variant="quiet" onClick={() => setMenu(m => !m)} aria-haspopup="menu" aria-expanded={menu}>
          <Icon name="boards" /> Boards <Icon name="chevron" size={14} />
        </button>
        <button className="btn" data-variant="quiet" aria-pressed={route.kind === 'changes' || route.kind === 'change'} onClick={() => go({ kind: 'changes' })}>
          Changes
        </button>
        {view && route.kind === 'board' && (
          <>
            <input
              key={view.board.id + view.board.name}
              className="bar-title"
              defaultValue={view.board.name}
              aria-label="Board name"
              onBlur={e => void rename(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            />
            <div className="bar-group">
              <button className="icon-btn" title="Undo (Cmd Z)" disabled={!view.history.canUndo} onClick={() => void undo()}>
                <Icon name="undo" />
              </button>
              <button className="icon-btn" title="Redo (Shift Cmd Z)" disabled={!view.history.canRedo} onClick={() => void redo()}>
                <Icon name="redo" />
              </button>
            </div>
          </>
        )}
        <div className="bar-spacer" />
        {view && route.kind === 'board' && (
          <>
            {linked && (
              <button className="btn" data-variant="quiet" onClick={() => go({ kind: 'change', id: linked.id })} title="The change this board explains">
                Evidence
              </button>
            )}
            <button className="btn" onClick={() => void startJob(() => api.suggestGroups(view.board.id))} title="One model call: groups and next steps, each with a reason, for you to accept or skip">
              Suggest groups
            </button>
            {hasRoute &&
              (routeRunning ? (
                <button className="btn" onClick={() => jobs.filter(j => j.kind === 'route' && j.state === 'running').forEach(j => void api.stopJob(j.id))}>Stop the route</button>
              ) : (
                <button className="btn" onClick={() => void startJob(() => api.runRoute(view.board.id))} title="Agents travel the route stop by stop, up to three at once">
                  Run the route
                </button>
              ))}
            <div style={{ position: 'relative' }}>
              <button ref={exportButton} className="btn" onClick={() => setExportMenu(m => !m)} aria-haspopup="menu" aria-expanded={exportMenu}>
                Export <Icon name="chevron" size={14} />
              </button>
              {exportMenu && (
                <div ref={exportMenuRef} className="menu" role="menu" style={{ top: 38, right: 0, minWidth: 180 }}>
                  {(['md', 'csv', 'html'] as const).map(format => (
                    <button
                      key={format}
                      className="menu-item"
                      role="menuitem"
                      onClick={() => {
                        setExportMenu(false)
                        void api.download(`/boards/${view.board.id}/export?format=${format}`).catch(e => fail(e.message))
                      }}
                    >
                      {format === 'md' ? 'Markdown' : format === 'csv' ? 'CSV' : 'HTML page'}
                    </button>
                  ))}
                </div>
              )}
            </div>
            {canTour && (
              <button
                className="btn"
                aria-pressed={touring}
                disabled={testing}
                title={testing ? 'Not while testing: the board is closed' : touring ? 'End the tour (Esc)' : 'Step through the board section by section'}
                onClick={() => setTouring(t => !t)}
              >
                Tour
              </button>
            )}
            {linked && (
              <button
                className="btn"
                data-variant={testing ? 'primary' : undefined}
                aria-pressed={testing}
                title={testing ? 'Stop testing (Esc). Answers so far are kept' : "Hide the board's answers and answer questions from memory"}
                onClick={() => {
                  if (!testing) {
                    // Testing is how readiness gets tracked: turn it on with the first test.
                    if (!readiness) void changeReadiness(true)
                    setPanel('defense')
                  }
                  setTesting(t => !t)
                }}
              >
                {testing ? 'Stop testing' : 'Test yourself'}
              </button>
            )}
            <button className="btn" aria-pressed={panel !== null} onClick={() => setPanel(p => (p ? null : linked ? 'summary' : 'suggestions'))}>
              <Icon name="inbox" /> Panel{pending ? <span className="chip" data-tone="accent">{pending}</span> : null}
            </button>
          </>
        )}
        <button
          ref={appearanceButton}
          className="icon-btn"
          aria-label="Appearance"
          title="Appearance: theme, board background and accent"
          aria-haspopup="dialog"
          aria-expanded={appearanceMenu}
          aria-pressed={appearanceMenu}
          onClick={() => setAppearanceMenu(m => !m)}
        >
          <Icon name="palette" />
        </button>
        <button ref={newButton} className="btn" data-variant="primary" onClick={() => setNewMenu(m => !m)} aria-haspopup="menu" aria-expanded={newMenu}>
          <Icon name="sparkle" /> New <Icon name="chevron" size={14} />
        </button>
        {menu && (
          <BoardMenu
            boards={boards}
            currentId={view?.board.id ?? null}
            trigger={boardsButton}
            onOpen={id => go({ kind: 'board', id })}
            onDelete={() => void deleteBoard()}
            onClose={closeMenu}
          />
        )}
        {appearanceMenu && (
          <AppearanceMenu appearance={appearance} trigger={appearanceButton} onChange={changeAppearance} onClose={closeAppearanceMenu} />
        )}
        {newMenu && (
          <NewMenu
            trigger={newButton}
            onExplain={() => setChangeOpen(true)}
            onPlan={() => setPlanOpen(true)}
            onBlank={() => void newBoard()}
            onDemo={() => void loadDemo()}
            onClose={closeNewMenu}
          />
        )}
      </header>

      <main className="workspace">
        {route.kind === 'changes' && <ChangesList changes={changes} onOpen={id => go({ kind: 'change', id })} onNew={() => setChangeOpen(true)} />}
        {route.kind === 'change' && <ChangePage id={route.id} refreshKey={refreshKey} onOpenBoard={id => go({ kind: 'board', id })} onError={fail} />}
        {route.kind === 'brief' && <BriefPage changeId={route.id} refreshKey={refreshKey} onBack={board => go(board ? { kind: 'board', id: board } : { kind: 'change', id: route.id })} onError={fail} />}
        {route.kind === 'board' && view && (
          <>
            <div style={{ position: 'relative', minWidth: 0, minHeight: 0, display: 'grid' }}>
              <JobStrip jobs={jobs} />
              <ReactFlowProvider>
                <Canvas
                  view={view}
                  apply={apply}
                  onUndo={() => void undo()}
                  onRedo={() => void redo()}
                  toast={say}
                  citations={citations}
                  busy={busyItems}
                  closedBook={testing}
                  standings={readiness}
                  focus={focus}
                  onHand={onHand}
                  onAsk={ids => setAsk(ids)}
                  openCitation={openCitation}
                  touring={touring && !testing}
                  onTourEnd={endTour}
                  comments={counts}
                  onComments={openComments}
                  activePin={panel === 'comments' ? openPin : null}
                  onPin={async (at, text) => {
                    let made = ''
                    const kept = await writeComment(async () => {
                      const result = await api.pin(view.board.id, at, text)
                      made = result.thread.id
                      return result
                    })
                    if (kept) openPinThread(made)
                    return kept
                  }}
                  onOpenPin={openPinThread}
                  onMovePin={(thread, at) => void writeComment(() => api.movePin(thread, at))}
                />
              </ReactFlowProvider>
            </div>
            {panel && (
              <div className="panel-dock" style={{ width: panelWidth }}>
              <div
                className="panel-resize"
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize the panel"
                aria-valuenow={panelWidth}
                aria-valuemin={PANEL_MIN}
                tabIndex={0}
                onPointerDown={startPanelResize}
                onKeyDown={e => {
                  if (e.key === 'ArrowLeft') resizePanel(panelWidth + 32)
                  else if (e.key === 'ArrowRight') resizePanel(panelWidth - 32)
                }}
                onDoubleClick={() => resizePanel(PANEL_DEFAULT)}
                title="Drag to resize; double-click to reset"
              />
              <aside className="panel" aria-label="Side panel">
                <div className="tabs" role="tablist">
                  {linked && <button className="tab" role="tab" aria-selected={panel === 'summary'} onClick={() => setPanel('summary')}>Summary</button>}
                  {linked && <button className="tab" role="tab" aria-selected={panel === 'defense'} onClick={() => setPanel('defense')}>Readiness</button>}
                  <button className="tab" role="tab" aria-selected={panel === 'suggestions'} onClick={() => setPanel('suggestions')}>
                    Suggestions{pending ? ` (${pending})` : ''}
                  </button>
                  <button className="tab" role="tab" aria-selected={panel === 'comments'} onClick={() => setPanel('comments')}>
                    Comments{view.comments.length ? ` (${view.comments.length})` : ''}
                  </button>
                </div>
                {panel === 'summary' && linked ? (
                  <SummaryPanel
                    items={view.board.items}
                    change={linked}
                    readiness={readiness}
                    onReadiness={on => void changeReadiness(on)}
                    onOpenBrief={() => go({ kind: 'brief', id: linked.id })}
                    onFocus={id => setFocus(f => ({ id, n: (f?.n ?? 0) + 1 }))}
                  />
                ) : panel === 'comments' ? (
                  <CommentsPanel
                    board={view.board}
                    threads={view.comments}
                    focus={commentFocus}
                    answering={answering}
                    onFocus={setCommentFocus}
                    onComment={(item, text) => writeComment(() => api.comment(view.board.id, item, text))}
                    onReply={(thread, text) => writeComment(() => api.reply(thread, text))}
                    onResolve={(thread, resolved) => void writeComment(() => api.resolveThread(thread, resolved))}
                    onShowSuggestions={() => setPanel('suggestions')}
                    highlight={openPin}
                    onGoToPin={thread => {
                      setOpenPin(thread)
                      setFocus(f => ({ id: thread, n: (f?.n ?? 0) + 1 }))
                    }}
                  />
                ) : panel === 'defense' && linked ? (
                  <DefensePanel
                    changeId={linked.id}
                    refreshKey={refreshKey}
                    citations={citations}
                    testing={testing}
                    onTesting={on => {
                      // Testing is how readiness gets tracked: a first test turns it on.
                      if (on && !readiness) void changeReadiness(true)
                      setTesting(on)
                    }}
                    enabled={readiness}
                    onEnabled={on => void changeReadiness(on)}
                    onError={fail}
                    onOpenCitation={openCitation}
                    onOpenBrief={() => {
                      setTesting(false)
                      go({ kind: 'brief', id: linked.id })
                    }}
                  />
                ) : (
                  <ProposalsPanel
                    board={view.board}
                    proposals={view.proposals}
                    onAccept={id => void decide(() => api.accept(id))}
                    onSkip={id => void decide(() => api.skip(id))}
                    onTakeBack={id => void decide(() => api.takeBack(id))}
                    onAcceptAll={p => void acceptAll(p)}
                  />
                )}
              </aside>
              </div>
            )}
          </>
        )}
        {route.kind === 'home' && (
          <div className="empty">
            <h1>Nothing here yet</h1>
            <p>Describe a plan and Claude lays it out, or explain a piece of finished work you want to be able to defend. Not sure where to start? The demo board shows everything on made-up data.</p>
            <div style={{ display: 'flex', gap: 'var(--s-2)', justifyContent: 'center' }}>
              <button className="btn" data-variant="primary" onClick={() => setPlanOpen(true)}>New board from a plan</button>
              <button className="btn" onClick={() => setChangeOpen(true)}>Explain a change</button>
              <button className="btn" onClick={() => void newBoard()}>Blank board</button>
              <button className="btn" disabled={loadingDemo} onClick={() => void loadDemo()} title="A board showing every component, made from a small made-up project. No model call.">
                {loadingDemo ? 'Building the demo…' : 'Load the demo board'}
              </button>
            </div>
          </div>
        )}
        {toast && (
          <div className="toast" data-kind={toast.kind} role="status">
            {toast.text}
          </div>
        )}
      </main>

      <PlanDialog open={planOpen} onClose={() => setPlanOpen(false)} onSubmit={planBoard} />
      <ExplainChangeDialog
        open={changeOpen}
        boards={boards}
        onClose={() => setChangeOpen(false)}
        onOpenChange={id => {
          setChangeOpen(false)
          go({ kind: 'change', id })
        }}
        onOpenBoard={id => {
          setChangeOpen(false)
          go({ kind: 'board', id })
        }}
      />
      <AskDialog
        open={ask !== null}
        count={ask?.length ?? 0}
        onClose={() => setAsk(null)}
        onAsk={question => {
          const ids = ask ?? []
          setAsk(null)
          if (boardId) void startJob(() => api.ask(boardId, question, ids))
        }}
      />
    </div>
  )
}
