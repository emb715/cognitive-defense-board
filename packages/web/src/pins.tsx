import { useViewport } from '@xyflow/react'
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { Point, Thread } from '../../core/src/comments.ts'
import { Composer } from './comments.tsx'

/** Below this many screen pixels a press on a pin is a click; past it, a drag. */
const DRAG_SLOP = 4
/** Room the new pin's composer takes to the right of its pin; with less left, it opens to the left. */
const DRAFT_ROOM = 340

type Props = {
  /** Open threads pinned to a spot on the board. */
  pins: Thread[]
  /** Where a new pin is being written, or null. */
  pending: Point | null
  /** The pin whose thread is open in the Comments tab. */
  active: string | null
  onOpen: (thread: string) => void
  onMove: (thread: string, at: Point) => void
  /** Keep the new pin's first comment. Resolves true when it was kept. */
  onSend: (text: string) => Promise<boolean>
  onCancel: () => void
}

/**
 * Comment pins over the canvas. Each sits at a spot in board coordinates, so it pans and zooms with
 * the board while staying the same size on screen. A pin shows only how many comments it holds,
 * never the words of the cards around it (test mode keeps them visible). Click opens its thread;
 * drag moves it.
 */
export function PinLayer({ pins, pending, active, onOpen, onMove, onSend, onCancel }: Props) {
  const { x: vx, y: vy, zoom } = useViewport()
  const screen = (at: Point) => ({ left: at.x * zoom + vx, top: at.y * zoom + vy })
  /** A pin being dragged, or just dropped and waiting for the board to come back with its new spot. */
  const [moved, setMoved] = useState<{ id: string; at: Point } | null>(null)
  const drag = useRef<{ id: string; from: Point; client: Point; moving: boolean } | null>(null)
  /** Set when a press turned into a drag, so the click that follows does not open the thread. */
  const dragged = useRef(false)
  const layer = useRef<HTMLDivElement>(null)
  useEffect(() => setMoved(null), [pins])

  const onDown = (event: ReactPointerEvent<HTMLButtonElement>, thread: Thread) => {
    if (event.button !== 0 || !thread.pin) return
    event.stopPropagation()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    drag.current = { id: thread.id, from: thread.pin, client: { x: event.clientX, y: event.clientY }, moving: false }
  }
  const at = (d: { from: Point; client: Point }, event: ReactPointerEvent) => ({
    x: Math.round(d.from.x + (event.clientX - d.client.x) / zoom),
    y: Math.round(d.from.y + (event.clientY - d.client.y) / zoom)
  })
  const onDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const d = drag.current
    if (!d) return
    if (!d.moving && Math.hypot(event.clientX - d.client.x, event.clientY - d.client.y) < DRAG_SLOP) return
    d.moving = true
    setMoved({ id: d.id, at: at(d, event) })
  }
  const onUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const d = drag.current
    drag.current = null
    if (!d?.moving) return
    dragged.current = true
    const to = at(d, event)
    setMoved({ id: d.id, at: to })
    if (to.x !== d.from.x || to.y !== d.from.y) onMove(d.id, to)
  }

  return (
    <div className="pin-layer" ref={layer}>
      {pins.map(thread => {
        const spot = moved?.id === thread.id ? moved.at : thread.pin!
        const count = thread.comments.length
        return (
          <button
            key={thread.id}
            className="comment-pin"
            data-active={thread.id === active ? '' : undefined}
            data-dragging={moved?.id === thread.id && drag.current ? '' : undefined}
            style={screen(spot)}
            title={`${count} comment${count === 1 ? '' : 's'}: open the thread (drag to move)`}
            aria-label={`Comment pin, ${count} comment${count === 1 ? '' : 's'}`}
            onPointerDown={e => onDown(e, thread)}
            onPointerMove={onDrag}
            onPointerUp={onUp}
            onPointerCancel={() => {
              drag.current = null
              setMoved(null)
            }}
            onClick={() => {
              if (dragged.current) dragged.current = false
              else onOpen(thread.id)
            }}
          >
            {count}
          </button>
        )
      })}
      {pending && (
        <div className="pin-draft" style={screen(pending)} data-flip={screen(pending).left + DRAFT_ROOM > (layer.current?.clientWidth || Infinity) ? '' : undefined}>
          <span className="comment-pin" data-active="" aria-hidden="true" />
          <div className="pin-draft-box" role="dialog" aria-label="New comment pin">
            <Composer label="Comment here" placeholder="Ask or note something here… (@claude to ask)" action="Comment" onSend={onSend} onCancel={onCancel} autoFocus />
          </div>
        </div>
      )}
    </div>
  )
}
