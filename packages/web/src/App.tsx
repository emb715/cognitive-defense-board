import { ReactFlowProvider } from '@xyflow/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Change, Layout, Proposal } from '../../core/src/types.ts'
import { api, watchChanges, type BoardSummary, type BoardView } from './api.ts'
import { Canvas } from './Canvas.tsx'
import { Icon } from './icons.tsx'
import { BoardMenu, PlanDialog, ProposalsPanel } from './Panels.tsx'

const boardFromHash = () => /^#\/board\/([A-Za-z0-9_-]+)/.exec(location.hash)?.[1] ?? null

export function App() {
  const [boardId, setBoardId] = useState<string | null>(boardFromHash)
  const [boards, setBoards] = useState<BoardSummary[]>([])
  const [view, setView] = useState<BoardView | null>(null)
  const [menu, setMenu] = useState(false)
  const [planOpen, setPlanOpen] = useState(false)
  const [panelOpen, setPanelOpen] = useState(true)
  const [toast, setToast] = useState<{ text: string; kind: 'info' | 'error' } | null>(null)
  const toastTimer = useRef<number | undefined>(undefined)
  const busy = useRef(0)

  const say = useCallback((text: string, kind: 'info' | 'error' = 'info') => {
    setToast({ text, kind })
    window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(null), kind === 'error' ? 6000 : 3000)
  }, [])

  const open = useCallback((id: string | null) => {
    location.hash = id ? `#/board/${id}` : ''
    setBoardId(id)
    setMenu(false)
  }, [])

  useEffect(() => {
    const onHash = () => setBoardId(boardFromHash())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  const refresh = useCallback(async () => {
    try {
      const list = await api.boards()
      setBoards(list)
      if (boardId) setView(await api.board(boardId))
      else if (list[0]) open(list[0].id)
      else setView(null)
    } catch (error) {
      say(error instanceof Error ? error.message : String(error), 'error')
      if (boardId) open(null)
    }
  }, [boardId, open, say])

  useEffect(() => void refresh(), [refresh])
  // A chat's MCP server writes to the same database: follow its changes, unless a write of ours is in flight.
  useEffect(() => watchChanges(() => busy.current === 0 && void refresh()), [refresh])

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

  const newBoard = async () => {
    const created = await run(() => api.create('Untitled board'))
    if (created?.board) open(created.board.id)
  }
  const planBoard = async (description: string, layout: Layout | undefined, signal: AbortSignal) => {
    const created = await api.fromPlan(description, layout, signal)
    setPlanOpen(false)
    open(created.board.id)
    void refresh()
  }
  const deleteBoard = async () => {
    if (!view || !window.confirm(`Delete "${view.board.name}"? This can't be undone.`)) return
    await run(() => api.remove(view.board.id).then(() => ({})))
    setMenu(false)
    open(boards.find(b => b.id !== view.board.id)?.id ?? null)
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
        <button className="btn" data-variant="quiet" onClick={() => setMenu(m => !m)} aria-haspopup="menu" aria-expanded={menu}>
          <Icon name="boards" /> Boards <Icon name="chevron" size={14} />
        </button>
        {view && (
          <input
            key={view.board.id + view.board.name}
            className="bar-title"
            defaultValue={view.board.name}
            aria-label="Board name"
            onBlur={e => void rename(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
        )}
        <div className="bar-group">
          <button className="icon-btn" title="Undo (Cmd Z)" disabled={!view?.history.canUndo} onClick={() => void undo()}>
            <Icon name="undo" />
          </button>
          <button className="icon-btn" title="Redo (Shift Cmd Z)" disabled={!view?.history.canRedo} onClick={() => void redo()}>
            <Icon name="redo" />
          </button>
        </div>
        <div className="bar-spacer" />
        <button className="btn" onClick={() => setPlanOpen(true)}>
          <Icon name="sparkle" /> New from plan
        </button>
        {view && (
          <button className="btn" aria-pressed={panelOpen} onClick={() => setPanelOpen(p => !p)}>
            <Icon name="inbox" /> Suggestions{pending ? <span className="chip" data-tone="accent">{pending}</span> : null}
          </button>
        )}
        {menu && (
          <BoardMenu
            boards={boards}
            currentId={view?.board.id ?? null}
            onOpen={open}
            onNew={() => void newBoard()}
            onPlan={() => {
              setMenu(false)
              setPlanOpen(true)
            }}
            onDelete={() => void deleteBoard()}
            onClose={() => setMenu(false)}
          />
        )}
      </header>

      <main className="workspace">
        {view ? (
          <ReactFlowProvider>
            <Canvas view={view} apply={apply} onUndo={() => void undo()} onRedo={() => void redo()} toast={say} />
          </ReactFlowProvider>
        ) : (
          <div className="empty">
            <h1>No boards yet</h1>
            <p>Describe a plan and Claude lays it out, or start from a blank board.</p>
            <div style={{ display: 'flex', gap: 'var(--s-2)', justifyContent: 'center' }}>
              <button className="btn" data-variant="primary" onClick={() => setPlanOpen(true)}>
                New board from a plan
              </button>
              <button className="btn" onClick={() => void newBoard()}>
                Blank board
              </button>
            </div>
          </div>
        )}
        {view && panelOpen && (
          <ProposalsPanel
            board={view.board}
            proposals={view.proposals}
            onAccept={id => void decide(() => api.accept(id))}
            onSkip={id => void decide(() => api.skip(id))}
            onTakeBack={id => void decide(() => api.takeBack(id))}
            onAcceptAll={p => void acceptAll(p)}
          />
        )}
        {toast && (
          <div className="toast" data-kind={toast.kind} role="status">
            {toast.text}
          </div>
        )}
      </main>

      <PlanDialog open={planOpen} onClose={() => setPlanOpen(false)} onSubmit={planBoard} />
    </div>
  )
}
