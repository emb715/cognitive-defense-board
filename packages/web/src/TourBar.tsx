import { useEffect, useRef } from 'react'

type Props = {
  title: string
  index: number
  count: number
  onPrevious: () => void
  onNext: () => void
  onExit: () => void
}

const NEXT = new Set(['ArrowRight', 'ArrowDown', 'PageDown', ' '])
const PREVIOUS = new Set(['ArrowLeft', 'ArrowUp', 'PageUp'])

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || Boolean(target.closest('dialog[open]')))

/** The guided tour's floating bar: where you are, and the way on. Arrows and Space move, Esc leaves. */
export function TourBar({ title, index, count, onPrevious, onNext, onExit }: Props) {
  const next = useRef<HTMLButtonElement>(null)
  // Focus lands here, so Space never re-presses the button that started the tour.
  useEffect(() => next.current?.focus(), [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isTyping(event.target) || event.metaKey || event.ctrlKey || event.altKey) return
      // A focused button answers Space and Enter itself.
      if ((event.key === ' ' || event.key === 'Enter') && event.target instanceof HTMLButtonElement) return
      const back = PREVIOUS.has(event.key) || (event.key === ' ' && event.shiftKey)
      if (event.key === 'Escape') onExit()
      else if (back) onPrevious()
      else if (NEXT.has(event.key)) onNext()
      else return
      // Captured first, so the canvas never also nudges a selected node or clears the selection.
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onPrevious, onNext, onExit])

  return (
    <div className="bar tour-bar" data-floating role="toolbar" aria-label="Guided tour">
      <div className="tour-stop" aria-live="polite">
        <strong title={title}>{title}</strong>
        <span className="tour-count">
          {index + 1} of {count}
        </span>
      </div>
      <div className="bar-divider" />
      <div className="bar-group">
        <button className="btn" data-size="sm" onClick={onPrevious} disabled={index === 0} title="Previous (Left arrow)">
          Previous
        </button>
        <button ref={next} className="btn" data-size="sm" data-variant="primary" onClick={onNext} title={index === count - 1 ? 'The last stop: centre it again' : 'Next (Right arrow or Space)'}>
          Next
        </button>
        <button className="btn" data-size="sm" data-variant="quiet" onClick={onExit} title="Exit the tour (Esc)">
          Exit
        </button>
      </div>
    </div>
  )
}
