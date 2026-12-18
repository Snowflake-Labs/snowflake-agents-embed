import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'
import { useSalesforceAuth, refreshWindow, classifySignInError, SignInError } from './useSalesforceAuth.js'
import * as bridgeMod from './bridge.js'

function mockBridge(jwt = 'jwt-1', expiresIn = 900) {
  const request = vi.fn(async (req: { type: string }) => (req.type === 'getJwt' ? { jwt, expiresIn } : {}))
  bridgeMod.setBridgeForTest({ request, dispose() {} } as unknown as bridgeMod.Bridge)
  return request
}

beforeEach(() => {
  vi.stubEnv('VITE_SALESFORCE_AUTH_MODE', 'external-oauth')
})
afterEach(() => {
  bridgeMod.setBridgeForTest(null)
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('refreshWindow', () => {
  it('maps a 900 s lifetime to a refresh at 80%', () => {
    expect(refreshWindow(900) - 60).toBe(720)
  })
})

describe('useSalesforceAuth (external-oauth)', () => {
  it('exchanges the Apex JWT for an edge session', async () => {
    const request = mockBridge()
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/session/jwt')) return Response.json({ session: 'sess-1', expiresIn: 900 })
      return Response.json({}) // /api/config
    })
    vi.stubGlobal('fetch', fetchMock)
    const { result } = renderHook(() => useSalesforceAuth())
    await waitFor(() => expect(result.current.ready).toBe(true))
    expect(result.current.token).toBe('sess-1')
    expect(request).toHaveBeenCalledWith({ type: 'getJwt' })
    const call = fetchMock.mock.calls.find((c) => String(c[0]).endsWith('/session/jwt'))!
    expect(JSON.parse((call[1] as RequestInit).body as string)).toEqual({ jwt: 'jwt-1' })
    expect((call[1] as RequestInit).credentials).toBe('omit')
  })

  it('surfaces a friendly error and recovers on retry', async () => {
    mockBridge()
    let ok = false
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/session/jwt')) return ok ? Response.json({ session: 's2', expiresIn: 900 }) : new Response('no', { status: 401 })
      return Response.json({})
    }))
    const { result } = renderHook(() => useSalesforceAuth())
    await waitFor(() => expect(result.current.error).toMatch(/Federation Id/))
    expect(result.current.error).toContain('(HTTP 401)')
    expect(result.current.token).toBeNull()
    ok = true
    await act(async () => { result.current.onRetry?.() })
    await waitFor(() => expect(result.current.token).toBe('s2'))
  })
})

describe('classifySignInError', () => {
  const cases: Array<[SignInError, RegExp]> = [
    [new SignInError('bridge-timeout', 'Salesforce did not respond.'), /did not answer/],
    [new SignInError('apex', 'no federation id'), /could not create a sign-in token: no federation id\. .*SnowflakeAgentsCert/],
    [new SignInError('origin', 'origin', 403), /ALLOWED_ORIGIN/],
    [new SignInError('token', 'token', 401), /Federation Id/],
    [new SignInError('server', 'server', 502), /unavailable \(HTTP 502\)/],
  ]
  it.each(cases)('maps %s to distinct copy', (err, re) => {
    expect(classifySignInError(err, true)).toMatch(re)
  })
  it('includes the status for HTTP failures', () => {
    expect(classifySignInError(new SignInError('origin', 'origin', 403), true)).toContain('(HTTP 403)')
  })
  it('falls back to the generic copy for unknown errors', () => {
    expect(classifySignInError(new Error('x'), true)).toMatch(/Could not sign in/)
    expect(classifySignInError(new Error('x'), false)).toMatch(/Could not connect/)
  })
})

describe('useSalesforceAuth (bridge failures)', () => {
  it('reports an Apex rejection distinctly from an edge failure', async () => {
    const request = vi.fn(async () => { throw new bridgeMod.BridgeRejection('Certificate not found') })
    bridgeMod.setBridgeForTest({ request, dispose() {} } as unknown as bridgeMod.Bridge)
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({})))
    const { result } = renderHook(() => useSalesforceAuth())
    await waitFor(() => expect(result.current.error).toMatch(/could not create a sign-in token: Certificate not found/))
  })

  it('reports a bridge timeout', async () => {
    const request = vi.fn(async () => { throw new Error('Salesforce did not respond.') })
    bridgeMod.setBridgeForTest({ request, dispose() {} } as unknown as bridgeMod.Bridge)
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({})))
    const { result } = renderHook(() => useSalesforceAuth())
    await waitFor(() => expect(result.current.error).toMatch(/did not answer/))
  })

  it('reports an edge origin refusal with its status', async () => {
    mockBridge()
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      url.endsWith('/session/jwt') ? new Response('no', { status: 403 }) : Response.json({})))
    const { result } = renderHook(() => useSalesforceAuth())
    await waitFor(() => expect(result.current.error).toMatch(/ALLOWED_ORIGIN/))
    expect(result.current.error).toContain('(HTTP 403)')
  })
})

describe('useSalesforceAuth (pat)', () => {
  it('mints a service session without asking Salesforce for a JWT', async () => {
    vi.stubEnv('VITE_SALESFORCE_AUTH_MODE', 'pat')
    const request = mockBridge()
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      url.endsWith('/session/service') ? Response.json({ session: 'svc', expiresIn: 3600 }) : Response.json({})))
    const { result } = renderHook(() => useSalesforceAuth())
    await waitFor(() => expect(result.current.token).toBe('svc'))
    expect(request).not.toHaveBeenCalled()
  })
})
