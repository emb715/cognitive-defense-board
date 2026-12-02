import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, ApiError, watchChanges } from '../src/api.ts'

/** Stands in for the browser's EventSource: tests fire its events by hand. */
class FakeEventSource {
  static all: FakeEventSource[] = []
  url: string
  closed = false
  onerror: (() => void) | null = null
  private listeners = new Map<string, Array<() => void>>()
  constructor(url: string) {
    this.url = url
    FakeEventSource.all.push(this)
  }
  addEventListener(type: string, listener: () => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }
  emit(type: string) {
    for (const listener of this.listeners.get(type) ?? []) listener()
  }
  close() {
    this.closed = true
  }
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('watchChanges', () => {
  beforeEach(() => {
    FakeEventSource.all = []
    vi.stubGlobal('EventSource', FakeEventSource)
    vi.stubGlobal('fetch', vi.fn(async () => json(200, { boards: [] })))
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  test('skips the first clock event (the state on connect) and reports later ones', () => {
    const onChange = vi.fn()
    const stop = watchChanges(onChange)
    const [source] = FakeEventSource.all
    expect(source!.url).toMatch(/^\/api\/events\?token=/)
    source!.emit('clock')
    expect(onChange).not.toHaveBeenCalled()
    source!.emit('clock')
    source!.emit('clock')
    expect(onChange).toHaveBeenCalledTimes(2)
    stop()
    expect(source!.closed).toBe(true)
  })

  test('reconnects after an error, checking the token, and skips the first event again', () => {
    const onChange = vi.fn()
    const stop = watchChanges(onChange)
    const first = FakeEventSource.all[0]!
    first.emit('clock')
    first.onerror?.()
    expect(first.closed).toBe(true)
    expect(FakeEventSource.all).toHaveLength(1)
    vi.advanceTimersByTime(2000)
    expect(fetch).toHaveBeenCalledWith('/api/boards', expect.anything())
    const second = FakeEventSource.all[1]!
    second.emit('clock')
    expect(onChange).not.toHaveBeenCalled()
    second.emit('clock')
    expect(onChange).toHaveBeenCalledTimes(1)
    stop()
  })

  test('stopping cancels a pending reconnect', () => {
    const stop = watchChanges(vi.fn())
    FakeEventSource.all[0]!.onerror?.()
    stop()
    vi.advanceTimersByTime(5000)
    expect(FakeEventSource.all).toHaveLength(1)
  })
})

describe('a 401 from the API', () => {
  const reload = vi.fn()
  beforeEach(() => {
    reload.mockReset()
    sessionStorage.clear()
    vi.stubGlobal('location', { ...window.location, reload })
  })
  afterEach(() => vi.unstubAllGlobals())

  test('reloads the page once to pick up a new token', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(401, { error: 'bad token' })))
    await expect(api.boards()).rejects.toThrow(new ApiError('bad token'))
    expect(reload).toHaveBeenCalledTimes(1)
    await expect(api.boards()).rejects.toThrow(ApiError)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  test('a successful call clears the guard, so a later restart reloads again', async () => {
    const responses = [json(401, {}), json(200, { boards: [] }), json(401, {})]
    vi.stubGlobal('fetch', vi.fn(async () => responses.shift()!))
    await expect(api.boards()).rejects.toThrow('request failed (401)')
    expect(await api.boards()).toEqual([])
    await expect(api.boards()).rejects.toThrow(ApiError)
    expect(reload).toHaveBeenCalledTimes(2)
  })

  test('other failures do not reload', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(500, { error: 'boom' })))
    await expect(api.boards()).rejects.toThrow('boom')
    expect(reload).not.toHaveBeenCalled()
  })
})
