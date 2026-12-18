// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { refreshDelayMs, useTokenRefresh, type UseTokenRefreshOptions } from './useTokenRefresh.js'

let handler: (() => Promise<string | null>) | undefined
const setOnUnauthorized = (fn: (() => Promise<string | null>) | undefined) => { handler = fn }

function opts(over: Partial<UseTokenRefreshOptions>): UseTokenRefreshOptions {
  return { mint: async () => ({ token: 't1', expiresIn: 3600 }), classifyError: () => 'copy', setOnUnauthorized, ...over }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  handler = undefined
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('refreshDelayMs', () => {
  it('refreshes 60s early and floors tiny or missing lifetimes', () => {
    expect(refreshDelayMs(3600)).toBe(3540_000)
    expect(refreshDelayMs(90)).toBe(30_000)
    expect(refreshDelayMs(undefined)).toBe(3540_000)
  })
})

describe('useTokenRefresh', () => {
  it('mints on mount, arms onUnauthorized, and disarms it on unmount', async () => {
    const { result, unmount } = renderHook(() => useTokenRefresh(opts({})))
    expect(result.current.loading).toBe(true)
    await act(async () => {})
    expect(result.current).toMatchObject({ token: 't1', error: null, loading: false })
    expect(handler).toBeDefined()
    unmount()
    expect(handler).toBeUndefined()
  })

  it('shares one in-flight mint between concurrent refreshes', async () => {
    let n = 0
    const mint = vi.fn(async () => ({ token: `t${++n}` }))
    const { result } = renderHook(() => useTokenRefresh(opts({ mint, autoStart: false })))
    let got: (string | null)[] = []
    await act(async () => { got = await Promise.all([handler!(), handler!(), result.current.refresh()]) })
    expect(mint).toHaveBeenCalledOnce()
    expect(got).toEqual(['t1', 't1', 't1'])
  })

  it('re-mints ahead of expiry', async () => {
    let n = 0
    const mint = vi.fn(async () => ({ token: `t${++n}`, expiresIn: 120 }))
    const { result } = renderHook(() => useTokenRefresh(opts({ mint })))
    await act(async () => {})
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(mint).toHaveBeenCalledTimes(2)
    expect(result.current.token).toBe('t2')
  })

  it('keeps the held token through retryable failures, then gives up with the host copy', async () => {
    const mint = vi.fn().mockRejectedValue(new Error('down'))
    const { result } = renderHook(() => useTokenRefresh(opts({ mint, autoStart: false })))
    act(() => result.current.accept('held'))
    let got: string | null = null
    await act(async () => { got = await handler!() })
    expect(got).toBe('held')
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    expect(mint).toHaveBeenCalledTimes(4)
    expect(result.current).toMatchObject({ token: null, error: 'copy' })
  })

  it('does not retry a non-retryable failure', async () => {
    const mint = vi.fn().mockRejectedValue(new Error('sso'))
    const { result } = renderHook(() => useTokenRefresh(opts({ mint, autoStart: false, isRetryable: () => false })))
    act(() => result.current.accept('held'))
    await act(async () => { await handler!() })
    expect(result.current).toMatchObject({ token: null, error: 'copy' })
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    expect(mint).toHaveBeenCalledOnce()
  })

  it('scheduleRefresh:false never re-mints on a timer', async () => {
    const mint = vi.fn(async () => ({ token: 'x' }))
    const { result } = renderHook(() => useTokenRefresh(opts({ mint, autoStart: false, scheduleRefresh: false })))
    act(() => result.current.accept('sid'))
    await act(async () => { await vi.advanceTimersByTimeAsync(4 * 3600_000) })
    expect(mint).not.toHaveBeenCalled()
  })

  it('retry clears the error and mints again', async () => {
    const mint = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValue({ token: 'ok' })
    const { result } = renderHook(() => useTokenRefresh(opts({ mint })))
    await act(async () => {})
    expect(result.current.error).toBe('copy')
    await act(async () => { result.current.retry() })
    expect(result.current).toMatchObject({ token: 'ok', error: null })
  })
})
