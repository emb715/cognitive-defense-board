import { useEffect, useState } from 'react'
import { api } from './api.ts'

/**
 * The defense brief, in the app: the same self-contained page you can download, shown in a frame
 * that runs no scripts. It holds the answers, so it warns while a drill is still open.
 */
export function BriefPage({ changeId, refreshKey, onBack, onError }: { changeId: string; refreshKey: number; onBack: (board: string | null) => void; onError: (text: string) => void }) {
  const [page, setPage] = useState<string | null>(null)
  const [board, setBoard] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [peek, setPeek] = useState(false)

  useEffect(() => {
    let live = true
    void Promise.all([api.briefPage(changeId), api.change(changeId)]).then(
      ([html, state]) => {
        if (!live) return
        setPage(html)
        setBoard(state.change.board)
        setOpen(state.drills.some(d => d.finishedAt === null && d.answered < d.questions))
      },
      e => onError(e instanceof Error ? e.message : String(e))
    )
    return () => {
      live = false
    }
  }, [changeId, refreshKey, onError])

  const download = (format: 'html' | 'md') => void api.download(`/changes/${changeId}/brief?format=${format}`).catch(e => onError(e.message))
  return (
    <div className="page brief-page">
      <div className="page-inner" style={{ maxWidth: 1120 }}>
        <div className="bar-group" style={{ justifyContent: 'space-between' }}>
          <button className="btn" data-variant="quiet" onClick={() => onBack(board)}>
            ← Back to the board
          </button>
          <div className="bar-group">
            <button className="btn" onClick={() => download('html')}>Download HTML</button>
            <button className="btn" onClick={() => download('md')}>Download Markdown</button>
            <button className="btn" onClick={() => document.querySelector<HTMLIFrameElement>('.brief-frame')?.contentWindow?.print()}>Print</button>
          </div>
        </div>
        {open && !peek ? (
          <div className="question">
            <div className="question-prompt">A drill is still open</div>
            <p className="panel-note">The brief shows the answers. Finish or end the drill first, so your answers stay your own.</p>
            <div className="proposal-actions">
              <button className="btn" data-variant="primary" onClick={() => onBack(board)}>Back to the drill</button>
              <button className="btn" onClick={() => setPeek(true)}>Show the answers anyway</button>
            </div>
          </div>
        ) : page ? (
          <iframe
            className="brief-frame"
            title="Defense brief"
            sandbox="allow-same-origin allow-modals allow-popups allow-popups-to-escape-sandbox"
            srcDoc={page}
            // Grow to the brief's own height so the page scrolls as one, not a box inside a box.
            onLoad={e => {
              const frame = e.currentTarget
              const fit = () => {
                // The body's own height, not the document's: the document never reports less than the
                // frame, so closing a section would never let the frame shrink back.
                const h = frame.contentDocument?.body.scrollHeight
                if (h) frame.style.height = `${h + 8}px`
              }
              fit()
              frame.contentDocument?.querySelectorAll('details').forEach(d => d.addEventListener('toggle', fit))
            }}
          />
        ) : (
          <p className="panel-note">Putting the brief together…</p>
        )}
      </div>
    </div>
  )
}
