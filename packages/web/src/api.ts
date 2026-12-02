import type { Board, Change, Layout, Proposal } from '../../core/src/types.ts'

export type History = { canUndo: boolean; canRedo: boolean }
export type BoardView = { board: Board; history: History; proposals: Proposal[] }
export type BoardSummary = Omit<Board, 'items'> & { counts: Record<string, number>; pending: number }

const token = document.querySelector<HTMLMetaElement>('meta[name="cdb-token"]')?.content ?? ''

export class ApiError extends Error {}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', 'x-cdb-token': token, ...(init.headers ?? {}) }
  })
  const body = await res.json().catch(() => ({}))
  if (res.status === 401) reloadForToken()
  if (!res.ok) throw new ApiError((body as { error?: string }).error ?? `request failed (${res.status})`)
  sessionStorage.removeItem(RELOADED)
  return body as T
}

const RELOADED = 'cdb-reloaded-for-token'

/** The server makes a new token each launch: a page left open across a restart reloads once to get it. */
function reloadForToken(): void {
  if (sessionStorage.getItem(RELOADED)) return
  sessionStorage.setItem(RELOADED, '1')
  location.reload()
}

const post = <T>(path: string, body?: unknown, signal?: AbortSignal) =>
  call<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body), signal })

export const api = {
  hasToken: () => token.length > 0,
  boards: () => call<{ boards: BoardSummary[] }>('/boards').then(r => r.boards),
  board: (id: string) => call<BoardView>(`/boards/${id}`),
  create: (name: string) => post<BoardView>('/boards', { name }),
  fromPlan: (description: string, layout: Layout | undefined, signal: AbortSignal) => post<BoardView>('/boards/from-plan', { description, layout }, signal),
  rename: (id: string, name: string) => call<BoardView>(`/boards/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  remove: (id: string) => call<{ ok: true }>(`/boards/${id}`, { method: 'DELETE' }),
  apply: (id: string, changes: Change[], options: { undoable?: boolean; label?: string } = {}) =>
    post<BoardView & { ids: string[] }>(`/boards/${id}/changes`, { changes, ...options }),
  undo: (id: string) => post<BoardView & { done: boolean; skipped: number }>(`/boards/${id}/undo`),
  redo: (id: string) => post<BoardView & { done: boolean; skipped: number }>(`/boards/${id}/redo`),
  accept: (itemId: string) => post<BoardView>(`/proposal-items/${itemId}/accept`),
  skip: (itemId: string) => post<{ ok: true }>(`/proposal-items/${itemId}/skip`),
  takeBack: (itemId: string) => post<BoardView>(`/proposal-items/${itemId}/take-back`)
}

/** Calls `onChange` whenever anything is written to the board database, by this page or a chat. */
export function watchChanges(onChange: () => void): () => void {
  let source: EventSource | null = null
  let retry: number | undefined
  let first = true
  const open = () => {
    source = new EventSource(`/api/events?token=${encodeURIComponent(token)}`)
    source.addEventListener('clock', () => {
      if (first) first = false
      else onChange()
    })
    source.onerror = () => {
      source?.close()
      first = true
      // Back after a restart? A cheap call finds out, and reloads the page if the token changed.
      retry = window.setTimeout(() => {
        void api.boards().catch(() => undefined)
        open()
      }, 2000)
    }
  }
  open()
  return () => {
    source?.close()
    window.clearTimeout(retry)
  }
}
