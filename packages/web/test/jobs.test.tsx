import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Job } from '../src/api.ts'
import { api } from '../src/api.ts'
import { JobStrip } from '../src/jobs.tsx'

vi.mock('../src/api.ts', () => ({ api: { stopJob: vi.fn(async () => ({ stopped: true })) } }))

const NOW = new Date('2026-06-01T12:00:00Z').getTime()
const job = (id: string, fields: Partial<Job>): Job => ({ id, kind: 'hand', label: `Job ${id}`, state: 'running', startedAt: NOW - 60_000, ...fields }) as Job

describe('JobStrip', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })
  afterEach(() => vi.useRealTimers())

  test('shows nothing without recent jobs', () => {
    const { container } = render(<JobStrip jobs={[job('old', { state: 'done', endedAt: NOW - 60_000 })]} />)
    expect(container.innerHTML).toBe('')
  })

  test('a running job shows its progress and a Stop that calls api.stopJob', () => {
    render(<JobStrip jobs={[job('a', { detail: 'Reading code' }), job('b', {})]} />)
    expect(screen.getByText('Reading code')).toBeTruthy()
    expect(screen.getByText('Working…')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: 'Stop' })[0]!)
    expect(api.stopJob).toHaveBeenCalledWith('a')
  })

  test('a finished job says how it ended, without Stop, then fades after 8 seconds', () => {
    render(<JobStrip jobs={[job('done', { state: 'done', endedAt: NOW - 1000 }), job('stopped', { state: 'stopped', endedAt: NOW - 1000 })]} />)
    expect(screen.getByText('Done.')).toBeTruthy()
    expect(screen.getByText('Stopped.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
    act(() => void vi.advanceTimersByTime(10_000))
    expect(screen.queryByText('Done.')).toBeNull()
  })

  test('a failed job shows its error for a minute', () => {
    render(<JobStrip jobs={[job('f', { state: 'failed', error: 'Claude is not signed in', endedAt: NOW - 1000 })]} />)
    act(() => void vi.advanceTimersByTime(30_000))
    expect(screen.getByText('Claude is not signed in')).toBeTruthy()
    act(() => void vi.advanceTimersByTime(30_000))
    expect(screen.queryByText('Claude is not signed in')).toBeNull()
  })

  test('shows at most five', () => {
    render(<JobStrip jobs={Array.from({ length: 7 }, (_, i) => job(`j${i}`, {}))} />)
    expect(screen.getAllByRole('button', { name: 'Stop' })).toHaveLength(5)
  })
})
