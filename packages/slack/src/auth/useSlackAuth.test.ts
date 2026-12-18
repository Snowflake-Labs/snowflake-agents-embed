import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import { SIGN_IN_COPY, useSlackAuth } from './useSlackAuth.js'
import { storedSession, storeSession } from './session.js'

afterEach(() => {
  vi.unstubAllGlobals()
  window.history.replaceState(null, '', '/')
})

describe('useSlackAuth', () => {
  it('asks for sign-in when there is no session', async () => {
    const { result } = renderHook(() => useSlackAuth())
    await waitFor(() => expect(result.current.error).toBe(SIGN_IN_COPY))
    expect(result.current.ready).toBe(false)
  })

  it('redeems the code in the fragment once for a session', async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ session: 's2', expiresIn: 3600, userName: 'Ada' })))
    vi.stubGlobal('fetch', fetchFn)
    window.history.replaceState(null, '', '/#code=c1')
    const { result } = renderHook(() => useSlackAuth(), { reactStrictMode: true })
    await waitFor(() => expect(result.current.currentUserName).toBe('Ada'))
    expect(result.current.ready).toBe(true)
    expect(result.current.token).toBe('s2')
    expect(storedSession()).toBe('s2')
    expect(window.location.hash).toBe('')
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(fetchFn.mock.calls[0]![0]).toBe('/session/redeem')
    expect(fetchFn.mock.calls[0]![1]?.body).toBe(JSON.stringify({ code: 'c1' }))
  })

  it('asks for sign-in when the code is refused', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })))
    window.history.replaceState(null, '', '/#code=spent')
    const { result } = renderHook(() => useSlackAuth())
    await waitFor(() => expect(result.current.error).toBe(SIGN_IN_COPY))
    expect(storedSession()).toBeNull()
  })

  it('clears a refused stored session and asks for sign-in', async () => {
    storeSession('stale')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })))
    const { result } = renderHook(() => useSlackAuth())
    await waitFor(() => expect(result.current.error).toBe(SIGN_IN_COPY))
    expect(storedSession()).toBeNull()
  })

  it('onRetry starts the Sign in with Slack flow', async () => {
    const assign = vi.fn()
    const original = window.location
    vi.stubGlobal('location', { ...original, assign, search: '', hash: '', pathname: '/' })
    const { result } = renderHook(() => useSlackAuth())
    await waitFor(() => expect(result.current.error).toBe(SIGN_IN_COPY))
    act(() => result.current.onRetry())
    expect(assign).toHaveBeenCalledWith('/link/start?app=1')
  })
})
