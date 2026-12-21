import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { classifySignInError, establish, handleFor, refreshWindow, remintSid, SID_KEY, SignInError, useServiceNowAuth } from './useServiceNowAuth.js'
import * as bridgeMod from './bridge.js'
import { resetEdgeInfo, setEdgeInfo } from './state.js'

function mockBridge(reply: unknown = { jwt: 'jwt-1', expiresIn: 300 }) {
  const request = vi.fn(async (req: { type: string }) => (req.type === 'getJwt' ? reply : {}))
  bridgeMod.setBridgeForTest({ request, dispose() {} } as unknown as bridgeMod.Bridge)
  return request
}

const bodyOf = (call: unknown[]) => JSON.parse((call[1] as RequestInit).body as string)

afterEach(() => {
  bridgeMod.setBridgeForTest(null)
  vi.unstubAllGlobals()
  resetEdgeInfo()
  sessionStorage.clear()
})

describe('refreshWindow', () => {
  it('maps a 300 s lifetime to a refresh at 80%', () => expect(refreshWindow(300) - 60).toBe(240))
})

describe('external-oauth', () => {
  it('exchanges the ServiceNow JWT for an edge session', async () => {
    const request = mockBridge()
    const fetchMock = vi.fn(async (url: string) => (url === '/session/jwt' ? Response.json({ session: 'sess-1', expiresIn: 300 }) : Response.json({})))
    vi.stubGlobal('fetch', fetchMock)
    const { result } = renderHook(() => useServiceNowAuth())
    await waitFor(() => expect(result.current.ready).toBe(true))
    expect(result.current.token).toBe('sess-1')
    expect(request).toHaveBeenCalledWith({ type: 'getJwt' })
    const call = fetchMock.mock.calls.find((c) => c[0] === '/session/jwt')!
    expect(bodyOf(call)).toEqual({ token: 'jwt-1', parentOrigin: '' })
    expect((call[1] as RequestInit).credentials).toBe('omit')
  })
  it('surfaces a friendly error and recovers on retry', async () => {
    mockBridge()
    let ok = false
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      url === '/session/jwt' ? (ok ? Response.json({ session: 's2', expiresIn: 300 }) : new Response('no', { status: 401 })) : Response.json({})))
    const { result } = renderHook(() => useServiceNowAuth())
    await waitFor(() => expect(result.current.error).toMatch(/maps to a Snowflake user/))
    expect(result.current.error).toContain('(HTTP 401)')
    ok = true
    await act(async () => { result.current.onRetry?.() })
    await waitFor(() => expect(result.current.token).toBe('s2'))
  })
  it('reports a scoped-app rejection, an empty reply and a bridge timeout distinctly', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({})))
    bridgeMod.setBridgeForTest({ request: vi.fn(async () => { throw new bridgeMod.BridgeRejection('No JWT provider') }), dispose() {} } as unknown as bridgeMod.Bridge)
    const a = renderHook(() => useServiceNowAuth())
    await waitFor(() => expect(a.result.current.error).toMatch(/could not create a sign-in token: No JWT provider/))
    a.unmount()
    mockBridge({})
    const b = renderHook(() => useServiceNowAuth())
    await waitFor(() => expect(b.result.current.error).toMatch(/returned no token/))
    b.unmount()
    bridgeMod.setBridgeForTest({ request: vi.fn(async () => { throw new Error('ServiceNow did not respond.') }), dispose() {} } as unknown as bridgeMod.Bridge)
    const c = renderHook(() => useServiceNowAuth())
    await waitFor(() => expect(c.result.current.error).toMatch(/did not answer/))
  })
})

describe('service modes', () => {
  it('mints a service session without asking ServiceNow for a JWT', async () => {
    setEdgeInfo({ mode: 'pat', perUserHistory: false })
    const request = mockBridge()
    const fetchMock = vi.fn(async (url: string) => (url === '/session/service' ? Response.json({ session: 'svc', expiresIn: 3600 }) : Response.json({})))
    vi.stubGlobal('fetch', fetchMock)
    const { result } = renderHook(() => useServiceNowAuth())
    await waitFor(() => expect(result.current.token).toBe('svc'))
    expect(request).not.toHaveBeenCalled()
    expect(bodyOf(fetchMock.mock.calls.find((c) => c[0] === '/session/service')!)).toEqual({ parentOrigin: '' })
  })
  it('does not retry an origin refusal', async () => {
    setEdgeInfo({ mode: 'pat', perUserHistory: false })
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url === '/session/service' ? new Response('no', { status: 403 }) : Response.json({}))))
    const { result } = renderHook(() => useServiceNowAuth())
    await waitFor(() => expect(result.current.error).toMatch(/ALLOWED_ORIGIN/))
  })
})

describe('snowflake-oauth', () => {
  it('asks the user to sign in when no sid is stored', async () => {
    setEdgeInfo({ mode: 'snowflake-oauth', perUserHistory: true })
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({})))
    const { result } = renderHook(() => useServiceNowAuth())
    await waitFor(() => expect(result.current.error).toMatch(/Sign in to Snowflake/))
    expect(result.current.ready).toBe(false)
  })
  it('resumes a stored sid', async () => {
    setEdgeInfo({ mode: 'snowflake-oauth', perUserHistory: true })
    sessionStorage.setItem(SID_KEY, 'stored-sid')
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url === '/session/oauth' ? Response.json({ session: 'o-sess', expiresIn: 600 }) : Response.json({}))))
    const { result } = renderHook(() => useServiceNowAuth())
    await waitFor(() => expect(result.current.token).toBe('o-sess'))
  })
  it('drops a stored sid the broker no longer knows', async () => {
    setEdgeInfo({ mode: 'snowflake-oauth', perUserHistory: true })
    sessionStorage.setItem(SID_KEY, 'old')
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url === '/session/oauth' ? new Response('gone', { status: 410 }) : Response.json({}))))
    const { result } = renderHook(() => useServiceNowAuth())
    await waitFor(() => expect(result.current.error).toMatch(/Sign in to Snowflake/))
    expect(sessionStorage.getItem(SID_KEY)).toBeNull()
  })
  it('opens the popup on sign in and becomes ready once the broker is done', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    setEdgeInfo({ mode: 'snowflake-oauth', perUserHistory: true })
    const popup = { location: { href: '' }, close: vi.fn() }
    vi.stubGlobal('open', vi.fn(() => popup))
    let done = false
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/oauth/init') return Response.json({ ticket: 't-1' })
      if (url === '/session/oauth') return done ? Response.json({ session: 'popup-sess', expiresIn: 600 }) : new Response('pending', { status: 409 })
      return Response.json({})
    }))
    const { result } = renderHook(() => useServiceNowAuth())
    await waitFor(() => expect(result.current.error).toMatch(/Sign in/))
    act(() => { result.current.onRetry?.() })
    await waitFor(() => expect(popup.location.href).toBe('/oauth/start?ticket=t-1'))
    done = true
    await act(async () => { await vi.advanceTimersByTimeAsync(3100) })
    await waitFor(() => expect(result.current.token).toBe('popup-sess'))
    expect(sessionStorage.getItem(SID_KEY)).toBeTruthy()
    vi.useRealTimers()
  })
  it('reports a blocked popup', async () => {
    setEdgeInfo({ mode: 'snowflake-oauth', perUserHistory: true })
    vi.stubGlobal('open', vi.fn(() => null))
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({})))
    const { result } = renderHook(() => useServiceNowAuth())
    await waitFor(() => expect(result.current.onRetry).toBeTypeOf('function'))
    act(() => { result.current.onRetry?.() })
    await waitFor(() => expect(result.current.error).toMatch(/popup was blocked/))
  })
  it('fails the flow when /oauth/init is refused', async () => {
    setEdgeInfo({ mode: 'snowflake-oauth', perUserHistory: true })
    const popup = { location: { href: '' }, close: vi.fn() }
    vi.stubGlobal('open', vi.fn(() => popup))
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url === '/oauth/init' ? new Response('no', { status: 400 }) : Response.json({}))))
    const { result } = renderHook(() => useServiceNowAuth())
    await waitFor(() => expect(result.current.onRetry).toBeTypeOf('function'))
    act(() => { result.current.onRetry?.() })
    await waitFor(() => expect(result.current.error).toMatch(/Could not start sign-in/))
    expect(popup.close).toHaveBeenCalled()
  })
})

describe('remintSid / establish', () => {
  it('refreshes the broker then reseals the sid', async () => {
    sessionStorage.setItem(SID_KEY, 'sid')
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url === '/oauth/refresh' ? Response.json({ ok: true }) : Response.json({ session: 'again', expiresIn: 600 }))))
    await expect(remintSid()).resolves.toEqual({ token: 'again', expiresIn: 600 })
  })
  it('gives up on a missing or rejected sid', async () => {
    await expect(remintSid()).rejects.toMatchObject({ kind: 'sid-gone' })
    sessionStorage.setItem(SID_KEY, 'sid')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('no', { status: 401 })))
    await expect(remintSid()).rejects.toMatchObject({ kind: 'sid-gone' })
    expect(sessionStorage.getItem(SID_KEY)).toBeNull()
  })
  it('surfaces a broker outage as a server error and an unsealable sid as gone', async () => {
    sessionStorage.setItem(SID_KEY, 'sid')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })))
    await expect(remintSid()).rejects.toMatchObject({ kind: 'server' })
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url === '/oauth/refresh' ? Response.json({}) : new Response('gone', { status: 410 }))))
    await expect(remintSid()).rejects.toMatchObject({ kind: 'sid-gone' })
  })
  it('treats a network failure as pending', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline') }))
    await expect(establish('sid')).resolves.toEqual({ status: 'pending' })
  })
  it('hashes the secret into a hex handle', async () => {
    expect(await handleFor('abc')).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe('classifySignInError', () => {
  const cases: Array<[SignInError, RegExp]> = [
    [new SignInError('bridge-timeout', 'x'), /did not answer/],
    [new SignInError('instance', 'no provider.'), /could not create a sign-in token: no provider\. .*JWT provider/],
    [new SignInError('origin', 'origin', 403), /ALLOWED_ORIGIN.*/],
    [new SignInError('mode', 'mode', 409), /SERVICENOW_AUTH_MODE/],
    [new SignInError('server', 'server', 502), /unavailable \(HTTP 502\)/],
    [new SignInError('sid-gone', 'x'), /Sign in to Snowflake/],
    [new SignInError('http', 'x', 418), /Could not connect.*\(HTTP 418\)/],
  ]
  it.each(cases)('maps %s to distinct copy', (err, re) => expect(classifySignInError(err, 'pat')).toMatch(re))
  it('names the token problem per mode', () => {
    expect(classifySignInError(new SignInError('token', 't', 401), 'external-oauth')).toMatch(/ServiceNow sign-in/)
    expect(classifySignInError(new SignInError('token', 't', 401), 'pat')).toMatch(/edge configuration/)
  })
  it('falls back to generic copy for unknown errors', () => {
    expect(classifySignInError(new Error('x'), 'snowflake-oauth')).toMatch(/Sign in to Snowflake/)
    expect(classifySignInError(new Error('x'), 'pat')).toMatch(/Could not connect/)
  })
})
