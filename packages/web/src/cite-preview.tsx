import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { CitationInfo } from './api.ts'
import type { Term } from '../../core/src/glossary.ts'

/**
 * A citation's preview: hover or focus a citation chip (on a card, an arrow's sources, a sequence
 * step) and a small popover shows what it points to, so the reader stays on the board. Click still
 * opens it. One layer per canvas draws it; chips only say when to show and hide.
 *
 * Shows only what the board already holds (the citation's title and excerpt) and never in test
 * mode: an anchor inside `.closed-book` gets no preview. A glossary term uses the same popover for
 * its meaning.
 */

export type Preview = {
  /** What the record is, as a word on the popover. */
  kind: 'code' | 'commit' | 'comment' | 'said' | 'record' | 'term'
  /** The first line: file:line, short sha and subject, who said it. */
  heading: string
  /** A second line: who and when. */
  meta?: string
  /** The excerpt: lines of code, a comment, a message. */
  body?: string
  /** Code reads in monospace and keeps its line breaks. */
  mono: boolean
  footer: string
}

const CODE_KINDS = new Set(['code', 'dependent', 'file_change', 'blame'])
const COMMENT_KINDS = new Set(['pr', 'pr_comment', 'review', 'issue', 'check'])
const PROSE_LIMIT = 320
const CODE_LINES = 10

const day = (at: number) => (Number.isFinite(at) && at > 0 ? new Date(at).toISOString().slice(0, 10) : undefined)
const joined = (...parts: Array<string | undefined>) => parts.filter(Boolean).join(' · ') || undefined

/** Prose trimmed to a few lines: HTML comments out, whitespace collapsed, cut at a word. */
export function trimProse(text: string, limit = PROSE_LIMIT): string {
  const flat = text.replace(/<!--[\s\S]*?-->/g, ' ').replace(/\s+/g, ' ').trim()
  if (flat.length <= limit) return flat
  const cut = flat.slice(0, limit)
  const space = cut.lastIndexOf(' ')
  return `${(space > limit * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`
}

/** A few lines of code, trailing blank lines dropped. */
function trimCode(text: string): string {
  const lines = text.replace(/\s+$/, '').split('\n')
  return lines.length > CODE_LINES ? [...lines.slice(0, CODE_LINES), '…'].join('\n') : lines.join('\n')
}

/** "path:line" from a citation label like "abc1234 path:line", when it names one. */
const whereOf = (c: CitationInfo) => /^[0-9a-f]{7} (.+)$/.exec(c.label)?.[1]

function footerOf(c: CitationInfo): string {
  if (c.href?.startsWith('https://')) return 'Click to open it'
  if (c.href?.startsWith('#/')) return 'Click to go to it'
  if (c.open) return 'Click to copy the command that opens it'
  return 'Nothing to open'
}

/** What a citation's popover says, by the kind of record it points to. */
export function previewOf(c: CitationInfo): Preview {
  const footer = footerOf(c)
  const text = c.text ?? ''
  if (CODE_KINDS.has(c.kind)) {
    const where = whereOf(c) ?? c.title
    return { kind: 'code', heading: where, meta: c.title !== where ? c.title : undefined, body: text.trim() ? trimCode(text) : undefined, mono: true, footer }
  }
  if (c.kind === 'commit' || c.kind === 'ref') {
    const sha = c.label.split(' ')[0]
    return { kind: 'commit', heading: c.kind === 'ref' ? c.label : `${sha} ${c.title}`, meta: joined(c.by, day(c.at)), body: text.trim() ? trimProse(text) : undefined, mono: false, footer }
  }
  if (COMMENT_KINDS.has(c.kind)) {
    return { kind: 'comment', heading: c.title, meta: joined(c.by, day(c.at)), body: text.trim() ? trimProse(text) : undefined, mono: false, footer }
  }
  if (c.kind === 'session_message') {
    const who = c.by === 'you' ? 'You said' : c.by === 'claude' ? 'Claude said' : 'Said'
    return { kind: 'said', heading: who, meta: day(c.at), body: trimProse(text || c.title), mono: false, footer }
  }
  if (c.kind === 'session_tool') {
    return { kind: 'said', heading: `Claude used ${c.title}`, meta: day(c.at), body: text.trim() ? trimCode(text) : undefined, mono: true, footer }
  }
  return { kind: 'record', heading: c.title || c.label, meta: day(c.at), body: text.trim() ? trimProse(text) : undefined, mono: false, footer }
}

/** What a glossary term's popover says: the term and its meaning here. */
export const termPreview = (t: Term): Preview => ({ kind: 'term', heading: t.term, body: t.meaning, mono: false, footer: 'From the glossary' })

// --- which chip is showing -----------------------------------------------------------------------

type Shown = { preview: Preview; anchor: Element } | null

/** How long the pointer rests on a chip before its preview shows. */
export const PREVIEW_DELAY = 300
export const PREVIEW_ID = 'cite-preview'

let shown: Shown = null
let timer: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()
const set = (next: Shown) => {
  if (shown?.anchor && shown.anchor !== next?.anchor) shown.anchor.removeAttribute('aria-describedby')
  shown = next
  next?.anchor.setAttribute('aria-describedby', PREVIEW_ID)
  for (const l of listeners) l()
}
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}
const read = () => shown

/** Tests in test mode: anything inside `.closed-book` stays unpreviewed. */
const testing = (el: Element) => el.closest('.closed-book') !== null

/** Hide the preview now, and drop one that was about to show. */
export function hidePreview() {
  clearTimeout(timer)
  timer = undefined
  if (shown) set(null)
}

function schedule(preview: () => Preview, anchor: Element) {
  clearTimeout(timer)
  if (testing(anchor)) return
  timer = setTimeout(() => {
    timer = undefined
    if (anchor.isConnected && !testing(anchor)) set({ preview: preview(), anchor })
  }, PREVIEW_DELAY)
}

/** Props that give a chip (a button, an SVG group) its preview. Spread them onto the element. */
export function previewProps(info: CitationInfo) {
  return showProps(() => previewOf(info))
}

/** Props that give a glossary term its meaning on hover or focus. */
export function termProps(term: Term) {
  return showProps(() => termPreview(term))
}

function showProps(preview: () => Preview) {
  return {
    onMouseEnter: (e: { currentTarget: Element }) => schedule(preview, e.currentTarget),
    onMouseLeave: hidePreview,
    onFocus: (e: { currentTarget: Element }) => schedule(preview, e.currentTarget),
    onBlur: hidePreview,
    // A click opens the citation itself; the preview has done its job.
    onPointerDown: hidePreview
  }
}

// --- the popover -------------------------------------------------------------------------------

const GAP = 6
const MARGIN = 8

/** Below the chip, or above it when there's no room; always inside the viewport. */
export function place(anchor: DOMRect, box: { width: number; height: number }, view: { width: number; height: number }) {
  const below = anchor.bottom + GAP
  const above = anchor.top - GAP - box.height
  const top = below + box.height <= view.height - MARGIN || above < MARGIN ? below : above
  const left = anchor.left + anchor.width / 2 - box.width / 2
  return {
    top: Math.max(MARGIN, Math.min(top, view.height - MARGIN - box.height)),
    left: Math.max(MARGIN, Math.min(left, view.width - MARGIN - box.width))
  }
}

/** Draws the preview of whichever chip is showing. Mount once, where the chips are; `off` in test mode. */
export function CitePreviewLayer({ off = false }: { off?: boolean }) {
  const current = useSyncExternalStore(subscribe, read, read)
  const box = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)

  useLayoutEffect(() => {
    if (!current || !box.current) return setPos(null)
    const r = box.current.getBoundingClientRect()
    setPos(place(current.anchor.getBoundingClientRect(), { width: r.width, height: r.height }, { width: window.innerWidth, height: window.innerHeight }))
  }, [current])

  useEffect(() => {
    if (!current) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && hidePreview()
    // The board pans and zooms under the chip; a preview left behind would point at nothing.
    const onMove = () => hidePreview()
    document.addEventListener('keydown', onKey)
    window.addEventListener('wheel', onMove, { capture: true, passive: true })
    window.addEventListener('scroll', onMove, { capture: true, passive: true })
    return () => {
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('wheel', onMove, { capture: true })
      window.removeEventListener('scroll', onMove, { capture: true })
    }
  }, [current])

  useEffect(() => {
    if (off) hidePreview()
  }, [off])
  useEffect(() => hidePreview, [])

  if (off || !current || testing(current.anchor)) return null
  const p = current.preview
  return createPortal(
    <div
      ref={box}
      id={PREVIEW_ID}
      className="cite-preview"
      role="tooltip"
      data-kind={p.kind}
      style={pos ? { top: pos.top, left: pos.left } : { top: 0, left: 0, visibility: 'hidden' }}
    >
      <div className="cite-preview-heading">{p.heading}</div>
      {p.meta && <div className="cite-preview-meta">{p.meta}</div>}
      {p.body && (p.mono ? <pre className="cite-preview-code">{p.body}</pre> : <p className="cite-preview-text">{p.body}</p>)}
      <div className="cite-preview-foot">{p.footer}</div>
    </div>,
    document.body
  )
}
