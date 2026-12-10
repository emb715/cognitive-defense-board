import { act, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { CitationInfo } from '../src/api.ts'
import { CitePreviewLayer, PREVIEW_DELAY, PREVIEW_ID, hidePreview, place, previewOf, previewProps, trimProse } from '../src/cite-preview.tsx'
import { SequenceDiagram } from '../src/diagrams.tsx'

const at = Date.parse('2026-11-30T20:16:24Z')
const info = (over: Partial<CitationInfo>): CitationInfo => ({ label: 'x', title: '', kind: 'record', source: 'git', at, text: '', redactions: 0, ...over })

describe('what a citation preview says, by record kind', () => {
  test('code: the file:line and the line itself, in monospace', () => {
    const p = previewOf(info({ kind: 'code', label: 'f701c74 server/core/src/quest.rs:371', title: 'server/core/src/quest.rs:371', text: 'pub fn finish_refusal(q: &Quest) -> Option<FinishRefusal> {', open: 'git -C repo show f701c74 -- server/core/src/quest.rs' }))
    expect(p).toMatchObject({ kind: 'code', heading: 'server/core/src/quest.rs:371', mono: true, body: 'pub fn finish_refusal(q: &Quest) -> Option<FinishRefusal> {' })
    expect(p.meta).toBeUndefined()
    expect(p.footer).toBe('Click to copy the command that opens it')
  })

  test('a dependent: where it is, what it uses, and the code', () => {
    const p = previewOf(info({ kind: 'dependent', label: 'f701c74 client/scripts/Game/ArtSheet.cs:6', title: 'client/scripts/Game/ArtSheet.cs:6 uses Game', text: 'namespace AoClient.Game;', href: 'https://github.com/o/r/blob/f701/client/scripts/Game/ArtSheet.cs#L6' }))
    expect(p).toMatchObject({ kind: 'code', heading: 'client/scripts/Game/ArtSheet.cs:6', meta: 'client/scripts/Game/ArtSheet.cs:6 uses Game', body: 'namespace AoClient.Game;', mono: true, footer: 'Click to open it' })
  })

  test('long code is cut to a few lines', () => {
    const text = Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n')
    const p = previewOf(info({ kind: 'file_change', label: 'abc1234 a.ts:1-30', title: 'M a.ts', text }))
    expect(p.body!.split('\n')).toHaveLength(11)
    expect(p.body!.endsWith('…')).toBe(true)
  })

  test('commit: short sha and subject, then author and date', () => {
    const p = previewOf(info({ kind: 'commit', label: 'f701c74', title: 'style(server): format the global quest store test', by: 'Ezequiel M. Benitez' }))
    expect(p).toMatchObject({ kind: 'commit', heading: 'f701c74 style(server): format the global quest store test', meta: 'Ezequiel M. Benitez · 2026-11-30', mono: false })
    expect(p.body).toBeUndefined()
  })

  test('a commit with no author still says when', () => {
    expect(previewOf(info({ kind: 'commit', label: 'f701c74', title: 'fix: x' })).meta).toBe('2026-11-30')
  })

  test('PR comments and reviews: who, and the comment trimmed', () => {
    const long = `This changes the quest store. ${'word '.repeat(200)}`
    const p = previewOf(info({ kind: 'pr_comment', source: 'github', label: '#291 comment server/x.rs:4', title: 'alice on server/x.rs:4', by: 'alice', text: long, href: 'https://github.com/o/r/pull/291#discussion_r1' }))
    expect(p).toMatchObject({ kind: 'comment', heading: 'alice on server/x.rs:4', meta: 'alice · 2026-11-30', mono: false, footer: 'Click to open it' })
    expect(p.body!.startsWith('This changes the quest store.')).toBe(true)
    expect(p.body!.length).toBeLessThanOrEqual(321)
    expect(p.body!.endsWith('…')).toBe(true)
    const review = previewOf(info({ kind: 'review', source: 'github', title: 'bob APPROVED #291', by: 'bob', text: 'Looks good' }))
    expect(review).toMatchObject({ kind: 'comment', meta: 'bob · 2026-11-30', body: 'Looks good' })
  })

  test('a PR body loses its hidden HTML comments', () => {
    const p = previewOf(info({ kind: 'pr', source: 'github', title: '#291 feat: quests', by: 'emb', text: '<!-- attribution: {"x":1} -->\n## What\n\nFirst slice.' }))
    expect(p.body).toBe('## What First slice.')
  })

  test('session messages: who said it, and what', () => {
    expect(previewOf(info({ kind: 'session_message', source: 'claude-code', label: 'session 1234abcd · 2026-11-30 20:16', title: 'Use the v0 table', text: 'Use the v0 table, it is migrated.', by: 'you', open: 'claude --resume 1234' }))).toMatchObject({
      kind: 'said',
      heading: 'You said',
      body: 'Use the v0 table, it is migrated.',
      footer: 'Click to copy the command that opens it'
    })
    expect(previewOf(info({ kind: 'session_message', source: 'transcript', text: 'I will reuse it.', by: 'claude' })).heading).toBe('Claude said')
    expect(previewOf(info({ kind: 'session_message', source: 'transcript', text: 'Who knows.' })).heading).toBe('Said')
  })

  test('a plan item says where it goes', () => {
    expect(previewOf(info({ kind: 'plan_item', source: 'plan-board', label: 'plan item n1', title: 'Ship it', href: '#/board/b1' }))).toMatchObject({ heading: 'Ship it', footer: 'Click to go to it' })
  })

  test('prose is cut at a word', () => {
    expect(trimProse('alpha beta gamma delta', 18)).toBe('alpha beta gamma…')
  })
})

describe('where the preview sits', () => {
  const view = { width: 800, height: 600 }
  const rect = (left: number, top: number, width = 40, height = 16) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect
  test('under the chip, centred', () => {
    expect(place(rect(380, 100), { width: 200, height: 100 }, view)).toEqual({ top: 122, left: 300 })
  })
  test('above it near the bottom, and inside the edges', () => {
    expect(place(rect(780, 560), { width: 200, height: 100 }, view)).toEqual({ top: 454, left: 592 })
    expect(place(rect(0, 10), { width: 200, height: 100 }, view).left).toBe(8)
  })
})

describe('the preview on the board', () => {
  const code = info({ kind: 'code', label: 'f701c74 server/core/src/quest.rs:371', title: 'server/core/src/quest.rs:371', text: 'pub fn finish_refusal() {}', href: 'https://github.com/o/r/blob/f701/server/core/src/quest.rs#L371' })
  const Board = ({ closed = false }: { closed?: boolean }) => (
    <div className={`canvas${closed ? ' closed-book' : ''}`}>
      <button className="cite" {...previewProps(code)}>
        {code.label}
      </button>
      <CitePreviewLayer off={closed} />
    </div>
  )
  const popover = () => document.getElementById(PREVIEW_ID)

  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    act(() => hidePreview())
    vi.useRealTimers()
  })

  test('shows after a short rest, with the code, and Esc dismisses it', () => {
    const { getByRole } = render(<Board />)
    const chip = getByRole('button')
    fireEvent.mouseEnter(chip)
    expect(popover()).toBeNull()
    act(() => vi.advanceTimersByTime(PREVIEW_DELAY))
    expect(popover()!.getAttribute('role')).toBe('tooltip')
    expect(popover()!.querySelector('.cite-preview-heading')!.textContent).toBe('server/core/src/quest.rs:371')
    expect(popover()!.querySelector('pre')!.textContent).toBe('pub fn finish_refusal() {}')
    expect(popover()!.textContent).toMatch(/Click to open it/)
    expect(chip.getAttribute('aria-describedby')).toBe(PREVIEW_ID)
    act(() => {
      fireEvent.keyDown(document, { key: 'Escape' })
    })
    expect(popover()).toBeNull()
    expect(chip.getAttribute('aria-describedby')).toBeNull()
  })

  test('leaving the chip before the delay shows nothing; leaving after hides it', () => {
    const { getByRole } = render(<Board />)
    const chip = getByRole('button')
    fireEvent.mouseEnter(chip)
    fireEvent.mouseLeave(chip)
    act(() => vi.advanceTimersByTime(PREVIEW_DELAY * 2))
    expect(popover()).toBeNull()
    fireEvent.mouseEnter(chip)
    act(() => vi.advanceTimersByTime(PREVIEW_DELAY))
    expect(popover()).not.toBeNull()
    act(() => {
      fireEvent.mouseLeave(chip)
    })
    expect(popover()).toBeNull()
  })

  test('keyboard focus shows it too, and blur hides it', () => {
    const { getByRole } = render(<Board />)
    const chip = getByRole('button')
    act(() => chip.focus())
    act(() => vi.advanceTimersByTime(PREVIEW_DELAY))
    expect(popover()).not.toBeNull()
    act(() => chip.blur())
    expect(popover()).toBeNull()
  })

  test('stays hidden in test mode', () => {
    const { getByRole } = render(<Board closed />)
    const chip = getByRole('button')
    fireEvent.mouseEnter(chip)
    act(() => chip.focus())
    act(() => vi.advanceTimersByTime(PREVIEW_DELAY * 2))
    expect(popover()).toBeNull()
    expect(chip.getAttribute('aria-describedby')).toBeNull()
  })

  test('hides when test mode starts while it is showing', () => {
    const { getByRole, rerender } = render(<Board />)
    fireEvent.mouseEnter(getByRole('button'))
    act(() => vi.advanceTimersByTime(PREVIEW_DELAY))
    expect(popover()).not.toBeNull()
    rerender(<Board closed />)
    expect(popover()).toBeNull()
  })

  test('a sequence step anchored to code previews it', () => {
    const body = 'Starts when: a player hands in\n1. Client → Host: hand-in (server/core/src/quest.rs:371)'
    const { container } = render(
      <div className="canvas">
        <SequenceDiagram body={body} evidence={['code:f701c74:server/core/src/quest.rs:371']} citations={{ 'code:f701c74:server/core/src/quest.rs:371': code }} open={() => {}} />
        <CitePreviewLayer />
      </div>
    )
    const step = container.querySelector('.step[data-anchored]')!
    expect(step.getAttribute('tabindex')).toBe('0')
    fireEvent.mouseEnter(step)
    act(() => vi.advanceTimersByTime(PREVIEW_DELAY))
    expect(popover()!.querySelector('pre')!.textContent).toBe('pub fn finish_refusal() {}')
  })
})
