import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { DefenseState, DrillView } from '../src/api.ts'

const question = (id: string) => ({ id, kind: 'why_not' as const, area: 'server/core', prompt: `Why ${id}?`, card: 'c' })
const drill = (answered: string[]): DrillView => ({
  id: 'd1',
  change: 'c1',
  board: 'b1',
  startedAt: Date.parse('2026-12-01T10:00:00Z'),
  finishedAt: null,
  readiness: null,
  questions: [question('q1'), question('q2')],
  answers: answered.map(q => ({ question: q, answer: 'x', grade: { score: 0.9, verdict: 'defended', covered: [], missed: [], wrong: [], feedback: 'ok', study: [] } as never, at: 1 }))
})
const state = (drills: DefenseState['drills'] = []): DefenseState => ({
  enabled: true,
  standings: [{ area: 'server/core', status: 'shaky' } as never],
  questions: [{ kind: 'why_not', ask: 'Why X and not Y?', status: 'shaky', available: true } as never],
  readiness: 40,
  drills
})

const api = vi.hoisted(() => ({
  defense: vi.fn(),
  startDrill: vi.fn(),
  drill: vi.fn(),
  answer: vi.fn(),
  answers: vi.fn(async () => ({ study: { items: [], studied: 0 } })),
  download: vi.fn(),
  deleteDrill: vi.fn(),
  studied: vi.fn()
}))
vi.mock('../src/api.ts', () => ({ api }))

const { DefensePanel } = await import('../src/defense.tsx')

/** The panel with test mode held by its parent, as the app holds it. */
function Harness({ initial = false }: { initial?: boolean }) {
  const [testing, setTesting] = useState(initial)
  return (
    <>
      <output aria-label="mode">{testing ? 'testing' : 'studying'}</output>
      <DefensePanel changeId="c1" refreshKey={0} citations={{}} testing={testing} onTesting={setTesting} onError={() => {}} onOpenCitation={() => {}} onOpenBrief={() => {}} />
    </>
  )
}

describe('readiness and test mode', () => {
  beforeEach(() => vi.clearAllMocks())

  test('studying is the default: where you stand, one way to test, and nothing resumes by itself', async () => {
    api.defense.mockResolvedValue(state([{ id: 'd1', startedAt: 1, finishedAt: null, readiness: null, questions: 2, answered: 1 }]))
    render(<Harness />)
    expect(await screen.findByText('40%')).toBeTruthy()
    expect(screen.getByText('Why X and not Y?')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Test yourself (1 left)' })).toBeTruthy()
    expect(api.drill).not.toHaveBeenCalled()
    expect(api.startDrill).not.toHaveBeenCalled()
    expect(screen.queryByText('End drill')).toBeNull()
  })

  test('turning test mode on with nothing paused starts a test; Stop testing leaves at once', async () => {
    api.defense.mockResolvedValue(state())
    api.startDrill.mockResolvedValue(drill([]))
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(await screen.findByRole('button', { name: 'Test yourself' }))
    expect(await screen.findByText('Why q1?')).toBeTruthy()
    expect(api.startDrill).toHaveBeenCalledWith('c1', 6)
    await user.click(screen.getByRole('button', { name: 'Stop testing' }))
    expect(screen.getByLabelText('mode').textContent).toBe('studying')
    await waitFor(() => expect(screen.queryByText('Why q1?')).toBeNull())
  })

  test('a paused test offers Continue at the first unanswered question, or a new test', async () => {
    api.defense.mockResolvedValue(state([{ id: 'd1', startedAt: 1, finishedAt: null, readiness: null, questions: 2, answered: 1 }]))
    api.drill.mockResolvedValue(drill(['q1']))
    const user = userEvent.setup()
    render(<Harness initial />)
    await user.click(await screen.findByRole('button', { name: 'Continue (1 left)' }))
    expect(await screen.findByText('Why q2?')).toBeTruthy()
    expect(api.startDrill).not.toHaveBeenCalled()
  })

  test('the last answer ends the test with no finish step', async () => {
    api.defense.mockResolvedValue(state())
    api.startDrill.mockResolvedValue({ ...drill(['q1']), questions: [question('q1'), question('q2')] })
    api.answer.mockResolvedValue({ grade: { score: 0.9, verdict: 'defended', covered: ['a'], missed: [], wrong: [], feedback: 'good', study: [] }, question: question('q2'), drill: { ...drill(['q1', 'q2']), finishedAt: 2 } })
    const user = userEvent.setup()
    render(<Harness initial />)
    await user.type(await screen.findByLabelText('Your answer'), 'because')
    await user.click(screen.getByRole('button', { name: 'Answer' }))
    await user.click(await screen.findByRole('button', { name: 'Done: see where you stand' }))
    expect(screen.getByLabelText('mode').textContent).toBe('studying')
  })
})
