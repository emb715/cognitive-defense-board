import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import type { ChangeSummary } from '../src/api.ts'
import { ChangesList, scopeChips } from '../src/changes.tsx'

describe('scopeChips', () => {
  test('is empty for an empty scope', () => {
    expect(scopeChips({})).toEqual([])
  })

  test('names every part of a full scope, in order', () => {
    expect(
      scopeChips({
        repo: '/Users/me/code/org/app',
        commits: { range: 'a1..b2', shas: ['x', 'y'] },
        branch: { name: 'feat/login', base: 'main' },
        prs: [12, 13],
        since: '2026-01-01',
        until: '2026-02-01',
        sessions: ['s1', 's2'],
        transcripts: ['t1'],
        planBoard: 'b1',
        paths: ['server', 'client']
      })
    ).toEqual([
      'repo org/app',
      'commits a1..b2',
      '2 commits',
      'branch feat/login vs main',
      'PRs #12 #13',
      '2026-01-01 → 2026-02-01',
      '2 sessions',
      '1 transcript',
      'plan board',
      'paths server, client'
    ])
  })

  test('fills open date ends and leaves out empty lists', () => {
    expect(scopeChips({ since: '2026-01-01', sessions: ['s'], prs: [], paths: [] })).toEqual(['2026-01-01 → now', '1 session'])
    expect(scopeChips({ until: '2026-02-01', branch: { name: 'dev' } })).toEqual(['branch dev', '… → 2026-02-01'])
  })
})

const change = (id: string, fields: Partial<ChangeSummary>): ChangeSummary => ({
  id,
  name: `Change ${id}`,
  scope: {},
  createdAt: 0,
  updatedAt: 0,
  collectedAt: null,
  warnings: [],
  board: null,
  counts: {},
  ...fields
})

describe('ChangesList', () => {
  test('says when there are none, and starts a new one', async () => {
    const onNew = vi.fn()
    render(<ChangesList changes={[]} onOpen={vi.fn()} onNew={onNew} />)
    expect(screen.getByText('None yet.')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Explain a piece of work' }))
    expect(onNew).toHaveBeenCalled()
  })

  test('lists changes with their scope, counts and board, and opens one', async () => {
    const onOpen = vi.fn()
    render(
      <ChangesList
        changes={[change('c1', { scope: { repo: '/x/org/app', prs: [4] }, counts: { git: 3, github: 1 }, board: 'b1' }), change('c2', {})]}
        onOpen={onOpen}
        onNew={vi.fn()}
      />
    )
    expect(screen.getByText('repo org/app')).toBeTruthy()
    expect(screen.getByText('PRs #4')).toBeTruthy()
    expect(screen.getByText('3 git · 1 github · board ready')).toBeTruthy()
    expect(screen.getByText('not collected yet')).toBeTruthy()
    await userEvent.click(screen.getByText('Change c2'))
    expect(onOpen).toHaveBeenCalledWith('c2')
  })
})
