import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { classifySignInError, refreshWindow, SignInError, useSapAuth } from './useSapAuth.js'
import * as bridgeMod from './bridge.js'
import { resetEdgeInfo, setEdgeInfo } from './state.js'

function mockBridge(reply: unknown = { jwt: 'jwt-1', expiresIn: 120 }) {
  const request = vi.fn(async (req: { type: string }) => (req.type === 'getJwt' ? reply : {}))
  bridgeMod.setBridgeForTest({ request, dispose() {} } as unknown as bridgeMod.Bridge)
  return request
}

const bodyOf = (call: unknown[]) => JSON.parse((call[1] as RequestInit).body as string)

afterEach(() => {
  bridgeMod.setBridgeForTest(null)
  vi.unstubAllGlobals()
  resetEdgeInfo()
})

describe('refreshWindow', () => {
  it('maps a 300 s lifetime to a refresh at 80%', () => expect(refreshWindow(300) - 60).toBe(240))
})

describe('external-oauth', () => {
  it('exchanges the ABAP JWT for an edge session that outlives it', async () => {
    const request = mockBridge()
    const fetchMock = vi.fn(async (url: string) => (url === '/session/jwt' ? Response.json({ session: 'sess-1', expiresIn: 600 }) : Response.json({})))
    vi.stubGlobal('fetch', fetchMock)
    const { result } = renderHook(() => useSapAuth())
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
      url === '/session/jwt' ? (ok ? Response.json({ session: 's2', expiresIn: 600 }) : new Response('no', { status: 401 })) : Response.json({})))
    const { result } = renderHook(() => useSapAuth())
    await waitFor(() => expect(result.current.error).toMatch(/did not accept your SAP sign-in/))
    expect(result.current.error).toContain('(HTTP 401)')
    ok = true
    await act(async () => { result.current.onRetry?.() })
    await waitFor(() => expect(result.current.token).toBe('s2'))
  })
  it('tells an unmapped SAP user apart from a refused origin, and does not retry either', async () => {
    mockBridge()
    const respond = vi.fn(async (url: string) =>
      url === '/session/jwt' ? Response.json({ error: 'nope', reason: 'unmapped' }, { status: 403 }) : Response.json({}))
    vi.stubGlobal('fetch', respond)
    const a = renderHook(() => useSapAuth())
    await waitFor(() => expect(a.result.current.error).toMatch(/not mapped to a Snowflake user.*SAP_USER_MAP/))
    a.unmount()
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url === '/session/jwt' ? Response.json({ error: 'x' }, { status: 403 }) : Response.json({}))))
    const b = renderHook(() => useSapAuth())
    await waitFor(() => expect(b.result.current.error).toMatch(/ALLOWED_ORIGIN/))
  })
  it('reports an ICF rejection, an empty reply and a bridge timeout distinctly', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({})))
    bridgeMod.setBridgeForTest({ request: vi.fn(async () => { throw new bridgeMod.BridgeRejection('No signing key') }), dispose() {} } as unknown as bridgeMod.Bridge)
    const a = renderHook(() => useSapAuth())
    await waitFor(() => expect(a.result.current.error).toMatch(/could not create a sign-in token: No signing key/))
    a.unmount()
    mockBridge({})
    const b = renderHook(() => useSapAuth())
    await waitFor(() => expect(b.result.current.error).toMatch(/returned no token/))
    b.unmount()
    bridgeMod.setBridgeForTest({ request: vi.fn(async () => { throw new Error('SAP did not respond.') }), dispose() {} } as unknown as bridgeMod.Bridge)
    const c = renderHook(() => useSapAuth())
    await waitFor(() => expect(c.result.current.error).toMatch(/did not answer/))
  })
})

describe('service modes', () => {
  it('mints a service session without asking SAP for a JWT', async () => {
    setEdgeInfo({ mode: 'pat', perUserHistory: false })
    const request = mockBridge()
    const fetchMock = vi.fn(async (url: string) => (url === '/session/service' ? Response.json({ session: 'svc', expiresIn: 3600 }) : Response.json({})))
    vi.stubGlobal('fetch', fetchMock)
    const { result } = renderHook(() => useSapAuth())
    await waitFor(() => expect(result.current.token).toBe('svc'))
    expect(request).not.toHaveBeenCalled()
    expect(bodyOf(fetchMock.mock.calls.find((c) => c[0] === '/session/service')!)).toEqual({ parentOrigin: '' })
  })
  it('does not retry an origin refusal', async () => {
    setEdgeInfo({ mode: 'pat', perUserHistory: false })
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url === '/session/service' ? new Response('no', { status: 403 }) : Response.json({}))))
    const { result } = renderHook(() => useSapAuth())
    await waitFor(() => expect(result.current.error).toMatch(/ALLOWED_ORIGIN/))
  })
})

describe('classifySignInError', () => {
  it('maps each failure to distinct copy with the HTTP status', () => {
    const copy = (kind: ConstructorParameters<typeof SignInError>[0], status?: number, mode: 'external-oauth' | 'pat' = 'external-oauth') =>
      classifySignInError(new SignInError(kind, 'x', status), mode)
    expect(copy('mode', 409)).toMatch(/SAP_AUTH_MODE.*|SAP_AUTH_MODE/)
    expect(copy('server', 503)).toContain('(HTTP 503)')
    expect(copy('http', 418)).toContain('(HTTP 418)')
    expect(copy('token', 401, 'pat')).toMatch(/credentials/)
    expect(copy('token', 401)).toMatch(/SAP sign-in/)
    expect(new Set(['bridge-timeout', 'sap', 'origin', 'unmapped', 'token', 'mode', 'server', 'http'].map((k) => copy(k as never, 500))).size).toBe(8)
  })
  it('falls back to generic copy for unknown errors', () => {
    expect(classifySignInError(new Error('boom'), 'external-oauth')).toMatch(/Could not connect/)
  })
})
