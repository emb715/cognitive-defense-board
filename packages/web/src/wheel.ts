/**
 * Who gets the mouse wheel over a card. A card body (`.scroll-body`) keeps it only while something
 * under the pointer can still scroll that way; otherwise the board pans. A pinch or Ctrl-wheel always
 * zooms the board. React Flow skips any wheel whose target sits inside `.nowheel`, so the class is set
 * on the body for this one event, before React Flow's own listener sees it.
 */

/** Whether `el` can scroll further in the wheel's direction. */
function canScroll(el: Element, dx: number, dy: number): boolean {
  const style = getComputedStyle(el)
  if (dy !== 0 && /(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 1) {
    if (dy > 0 ? el.scrollTop + el.clientHeight < el.scrollHeight - 1 : el.scrollTop > 0) return true
  }
  if (dx !== 0 && /(auto|scroll)/.test(style.overflowX) && el.scrollWidth > el.clientWidth + 1) {
    if (dx > 0 ? el.scrollLeft + el.clientWidth < el.scrollWidth - 1 : el.scrollLeft > 0) return true
  }
  return false
}

/** True when the wheel belongs to the card under it, false when the board should pan or zoom. */
export function cardKeepsWheel(target: EventTarget | null, event: { deltaX: number; deltaY: number; ctrlKey: boolean }): boolean {
  if (event.ctrlKey || !(target instanceof Element)) return false
  const body = target.closest('.scroll-body')
  if (!body) return false
  for (let el: Element | null = target; el; el = el.parentElement) {
    if (canScroll(el, event.deltaX, event.deltaY)) return true
    if (el === body) break
  }
  return false
}

/** Mark the body under a wheel event before React Flow decides; listen in the capture phase. */
export function routeWheel(event: WheelEvent): void {
  if (!(event.target instanceof Element)) return
  const body = event.target.closest('.scroll-body')
  body?.classList.toggle('nowheel', cardKeepsWheel(event.target, event))
}
