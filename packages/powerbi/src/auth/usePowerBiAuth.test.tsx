import { describe, expect, it, vi, beforeEach } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { setConfig } from '../config.js'
import { installFakeVisual } from '../test/fakeVisualHost.js'
import { usePowerBiAuth, decodeJwtClaims } from './usePowerBiAuth.js'

beforeEach(() => {
  vi.restoreAllMocks()
  setConfig({ edgeUrl: 'https://edge.test', authMode: 'entra-sso' })
})

function mockFetch(handler: (url: string, init: RequestInit) => Response) {
  vi.stubGlobal('fetch', vi.fn(async (u: string, i: RequestInit) => handler(u, i)))
}

describe('usePowerBiAuth', () => {
  it('exchanges the Entra token for an edge session', async () => {
    installFakeVisual()
    mockFetch((u) => u.endsWith('/token/exchange')
      ? new Response(JSON.stringify({ edgeSession: 'EDGE', expiresIn: 3600 }))
      : new Response(JSON.stringify({}), { status: 200 }))
    const { result } = renderHook(() => usePowerBiAuth())
    await waitFor(() => expect(result.current.ready).toBe(true))
    expect(result.current.token).toBe('EDGE')
    expect(result.current.currentUserName).toBe('Ada')
  })

  it.each([[1, /not granted/], [2, /not supported/], [3, /admin/]])('surfaces privilege status %i', async (status, re) => {
    const { host } = installFakeVisual()
    host.acquireAADTokenService.acquireAADTokenstatus.mockResolvedValue(status)
    const { result } = renderHook(() => usePowerBiAuth())
    await waitFor(() => expect(result.current.error).toMatch(re))
    expect(result.current.ready).toBe(false)
  })

  it('reports a rejected exchange', async () => {
    installFakeVisual()
    mockFetch(() => new Response('', { status: 401 }))
    const { result } = renderHook(() => usePowerBiAuth())
    await waitFor(() => expect(result.current.error).toMatch(/rejected/))
  })

  it('is ready immediately in shared-secret mode', () => {
    setConfig({ authMode: 'shared-secret', sharedSecret: 's' })
    mockFetch(() => new Response(JSON.stringify({}), { status: 200 }))
    const { result } = renderHook(() => usePowerBiAuth())
    expect(result.current.ready).toBe(true)
    expect(result.current.onRetry).toBeUndefined()
  })

  it('decodes claims and tolerates garbage', () => {
    expect(decodeJwtClaims('a.' + btoa('{"name":"X"}') + '.c')).toEqual({ name: 'X' })
    expect(decodeJwtClaims('nope')).toEqual({})
  })

  it('gateway mode shows the device code, launches the page and polls to a session', async () => {
    const { host } = installFakeVisual()
    setConfig({ edgeUrl: 'https://edge.test', authMode: 'gateway' })
    let polls = 0
    mockFetch((u) => {
      if (u.endsWith('/session/start')) return new Response(JSON.stringify({ deviceCode: 'D', userCode: 'ABCD', verificationUri: 'https://login.test/device', expiresIn: 900, interval: 0 }))
      if (u.endsWith('/session/poll')) return ++polls < 2 ? new Response(JSON.stringify({ status: 'pending' }), { status: 202 }) : new Response(JSON.stringify({ status: 'ok', edgeSession: 'GW', expiresIn: 3600 }))
      return new Response(JSON.stringify({}))
    })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { result } = renderHook(() => usePowerBiAuth())
    await waitFor(() => expect(result.current.error).toMatch(/ABCD/))
    // AppShell renders "Connecting..." while loading, which would hide the code.
    expect(result.current.loading).toBe(false)
    expect(host.launchUrl).toHaveBeenCalledWith('https://login.test/device')
    await vi.advanceTimersByTimeAsync(10_000)
    await waitFor(() => expect(result.current.token).toBe('GW'))
    vi.useRealTimers()
  })

  it('uses an embedded tokenProvider instead of any sign-in', async () => {
    installFakeVisual()
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    setConfig({ edgeUrl: 'https://edge.test', authMode: 'gateway', tokenProvider: async () => ({ edgeSession: 'EMB', expiresIn: 3600 }) })
    const { result } = renderHook(() => usePowerBiAuth())
    await waitFor(() => expect(result.current.token).toBe('EMB'))
    expect(fetchSpy.mock.calls.some((c) => String(c[0]).includes('/session/'))).toBe(false)
  })
})
