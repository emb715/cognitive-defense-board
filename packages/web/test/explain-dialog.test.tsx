import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { Job, LocalRepo, Resolved } from '../src/api.ts'

const repo = (path: string, github: string | null, extra: Partial<LocalRepo> = {}): LocalRepo => ({ path, name: path.split('/').pop()!, github, touchedAt: 1, ...extra })
const job = (fields: Partial<Job> = {}): Job => ({ id: 'j1', kind: 'explain', label: 'Explaining X', state: 'running', startedAt: 1, change: 'c1', ...fields })

const api = vi.hoisted(() => ({
  repos: vi.fn(),
  resolveWhat: vi.fn(),
  sessions: vi.fn(async () => []),
  addTranscript: vi.fn(),
  quickChange: vi.fn(),
  change: vi.fn()
}))
vi.mock('../src/api.ts', () => ({ api }))

const { ExplainChangeDialog, progressOf } = await import('../src/changes.tsx')

const APP = repo('/Users/me/projects/app', 'acme/app', { usedAt: 5 })
const LIB = repo('/Users/me/code/lib', 'acme/lib')

beforeEach(() => {
  vi.clearAllMocks()
  api.repos.mockResolvedValue([APP, LIB])
  api.sessions.mockResolvedValue([])
})

const props = () => ({ open: true, boards: [], onClose: vi.fn(), onOpenChange: vi.fn(), onOpenBoard: vi.fn() })

describe('ExplainChangeDialog', () => {
  test('both buttons wait for something to explain', async () => {
    render(<ExplainChangeDialog {...props()} />)
    await screen.findAllByRole('option', { name: /acme\// })
    expect((screen.getByRole('button', { name: 'Collect and explain' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Just collect' }) as HTMLButtonElement).disabled).toBe(true)
  })

  test('lists known repos newest first, marking the used ones', async () => {
    render(<ExplainChangeDialog {...props()} />)
    const options = await screen.findAllByRole('option', { name: /acme\// })
    expect(options.map(o => o.textContent)).toEqual(['acme/app · ~/projects/app · used before', 'acme/lib · ~/code/lib'])
  })

  test('a PR link picks its clone, names the change after the PR, and "Collect and explain" opens the board when ready', async () => {
    const user = userEvent.setup()
    const resolved: Resolved = { ok: true, scope: { repo: APP.path, prs: [298] }, name: 'Global quests', repo: APP, summary: 'PR #298 in acme/app', warnings: [] }
    api.resolveWhat.mockResolvedValue(resolved)
    api.quickChange.mockResolvedValue({ change: { id: 'c1' }, job: job() })
    api.change
      .mockResolvedValueOnce({ change: { id: 'c1', board: null }, jobs: [job({ detail: 'Explaining… (3 records)' })] })
      .mockResolvedValue({ change: { id: 'c1', board: 'b9' }, jobs: [job({ state: 'done', detail: 'Board ready: 4 cited cards, 0 inferred' })] })
    const p = props()
    render(<ExplainChangeDialog {...p} />)
    await user.type(screen.getByLabelText('What to explain'), 'https://github.com/acme/app/pull/298')
    expect(await screen.findByText('PR #298 in acme/app · ~/projects/app')).toBeTruthy()
    expect(api.resolveWhat).toHaveBeenLastCalledWith('https://github.com/acme/app/pull/298', undefined, expect.any(AbortSignal))
    await waitFor(() => expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Global quests'))
    expect((screen.getByLabelText(/^Repository/) as HTMLSelectElement).value).toBe(APP.path)

    await user.click(screen.getByRole('button', { name: 'Collect and explain' }))
    expect(api.quickChange).toHaveBeenCalledWith('Global quests', expect.objectContaining({ repo: APP.path, prs: [298] }), true)
    expect(await screen.findByRole('list', { name: 'Progress' })).toBeTruthy()
    await waitFor(() => expect(p.onOpenBoard).toHaveBeenCalledWith('b9'), { timeout: 3000 })
  })

  test('a name the person typed is kept when the box is read again', async () => {
    const user = userEvent.setup()
    api.resolveWhat.mockResolvedValue({ ok: true, scope: { repo: APP.path, branch: { name: 'feat/x' } }, name: 'feat/x', repo: APP, summary: 'branch feat/x', warnings: [] })
    render(<ExplainChangeDialog {...props()} />)
    await screen.findAllByRole('option', { name: /acme\// })
    await user.type(screen.getByLabelText('Name'), 'My name')
    await user.selectOptions(screen.getByLabelText(/^Repository/), APP.path)
    await user.type(screen.getByLabelText('What to explain'), 'feat/x')
    expect(await screen.findByText(/branch feat\/x/)).toBeTruthy()
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('My name')
  })

  test('a PR with no clone asks for the folder and keeps the buttons off', async () => {
    const user = userEvent.setup()
    api.resolveWhat.mockResolvedValue({ ok: false, needsRepo: 'acme/web', error: 'No clone of acme/web found on this computer. Pick the folder where it is cloned.' })
    render(<ExplainChangeDialog {...props()} />)
    await user.type(screen.getByLabelText('What to explain'), 'acme/web#5')
    expect(await screen.findByText(/No clone of acme\/web/)).toBeTruthy()
    expect(screen.getByText('Repository (pick the folder)')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Collect and explain' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Just collect' }) as HTMLButtonElement).disabled).toBe(true)
    await user.selectOptions(screen.getByLabelText(/^Repository/), 'Another folder…')
    await user.type(screen.getByLabelText('Folder (absolute path)'), '/Users/me/web')
    await waitFor(() => expect(api.resolveWhat).toHaveBeenLastCalledWith('acme/web#5', '/Users/me/web', expect.any(AbortSignal)))
  })

  test('"Just collect" makes no model call and opens the change page', async () => {
    const user = userEvent.setup()
    api.resolveWhat.mockResolvedValue({ ok: true, scope: { repo: LIB.path, commits: { range: 'a..b' } }, name: 'Commits a..b', repo: LIB, summary: 'commits a..b', warnings: [] })
    api.quickChange.mockResolvedValue({ change: { id: 'c2' }, job: job({ kind: 'collect', change: 'c2' }) })
    api.change.mockResolvedValue({ change: { id: 'c2', board: null }, jobs: [job({ kind: 'collect', change: 'c2', state: 'done' })] })
    const p = props()
    render(<ExplainChangeDialog {...p} />)
    await screen.findAllByRole('option', { name: /acme\// })
    await user.selectOptions(screen.getByLabelText(/^Repository/), LIB.path)
    await user.type(screen.getByLabelText('What to explain'), 'a..b')
    await screen.findByText(/commits a\.\.b/)
    await user.click(screen.getByRole('button', { name: 'Just collect' }))
    expect(api.quickChange).toHaveBeenCalledWith('Commits a..b', expect.objectContaining({ commits: { range: 'a..b' } }), false)
    await waitFor(() => expect(p.onOpenChange).toHaveBeenCalledWith('c2'), { timeout: 3000 })
    expect(p.onOpenBoard).not.toHaveBeenCalled()
  })
})

describe('progressOf', () => {
  test('walks Collecting, Explaining, Board ready', () => {
    expect(progressOf(job({ detail: 'Collecting…' }), true).steps.map(s => s.state)).toEqual(['now', 'next', 'next'])
    expect(progressOf(job({ detail: 'Explaining… pass 1' }), true).steps.map(s => s.state)).toEqual(['done', 'now', 'next'])
    expect(progressOf(job({ state: 'done', detail: 'Board ready: 3' }), true).steps.map(s => s.state)).toEqual(['done', 'done', 'done'])
  })
  test('a failure says why; collecting only has two steps', () => {
    expect(progressOf(job({ state: 'failed', error: 'Nothing collected' }), true).detail).toBe('Nothing collected')
    expect(progressOf(job({ kind: 'collect', state: 'done' }), false).steps.map(s => s.label)).toEqual(['Collecting…', 'Collected'])
  })
})
