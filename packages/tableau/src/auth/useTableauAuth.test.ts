import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'
import { useTableauAuth } from './useTableauAuth'
import { isTableauDirectMode, setTableauDirectMode, setTableauOnUnauthorized, tableauHostAdapter } from '../host/hostAdapter'
import { initTableauDashboardContext, resetTableauDashboardContext } from '../tableau/context'

const SID_KEY = 'agents-embed-tableau-oauth-sid'

async function flush() {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
}

type Handler = (body: any) => Response | Promise<Response>

/** Route fetch by path; an unrouted path answers 404, like a server with no edge in front. */
function routeFetch(routes: Record<string, Handler>) {
  const mock = vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(init.body as string) : undefined
    const handler = routes[new URL(url, 'http://localhost').pathname]
    return handler ? handler(body) : new Response('Not Found', { status: 404 })
  })
  vi.stubGlobal('fetch', mock)
  return mock
}

const paths = (mock: ReturnType<typeof vi.fn>) => mock.mock.calls.map((c) => new URL(c[0] as string, 'http://localhost').pathname)
const session = (value: string, expiresIn = 600) => Response.json({ session: value, expiresIn })

beforeEach(() => {
  sessionStorage.clear()
  setTableauDirectMode(false)
  vi.stubEnv('VITE_TABLEAU_AUTH_MODE', 'pat')
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  setTableauOnUnauthorized(undefined)
  setTableauDirectMode(false)
  resetTableauDashboardContext()
  delete (globalThis as any).tableau
})

describe('useTableauAuth in pat mode', () => {
  it('mints an edge session on mount and becomes ready with it as the token', async () => {
    const fetchMock = routeFetch({ '/session/service': () => session('svc-session', 3600) })
    const { result } = renderHook(() => useTableauAuth())
    expect(result.current.ready).toBe(false)
    await flush()
    expect(result.current).toMatchObject({ token: 'svc-session', ready: true, error: null })
    expect(paths(fetchMock)).toEqual(['/session/service'])
    expect(isTableauDirectMode()).toBe(false)
  })

  it('falls back to direct mode (ready, no token) when there is no edge', async () => {
    routeFetch({})
    const { result } = renderHook(() => useTableauAuth())
    await flush()
    expect(result.current).toEqual({ token: null, ready: true, loading: false, error: null })
    expect(isTableauDirectMode()).toBe(true)
  })

  it('surfaces an error and a retry when the edge refuses the session', async () => {
    routeFetch({ '/session/service': () => Response.json({ error: 'Forbidden origin' }, { status: 403 }) })
    const { result } = renderHook(() => useTableauAuth())
    await flush()
    expect(result.current.ready).toBe(false)
    expect(result.current.error).toMatch(/connect/i)
    expect(typeof result.current.onRetry).toBe('function')
  })

  it('re-mints the session on a 401 through onUnauthorized', async () => {
    let n = 0
    routeFetch({ '/session/service': () => session(`svc-${++n}`, 3600) })
    renderHook(() => useTableauAuth())
    await flush()
    let next: string | null = null
    await act(async () => { next = await tableauHostAdapter.onUnauthorized!() })
    expect(next).toBe('svc-2')
  })

  it('surfaces currentUserName from the dashboard\'s TableauServerUsername parameter', async () => {
    routeFetch({ '/session/service': () => session('s') })
    ;(globalThis as any).tableau = {
      TableauEventType: { FilterChanged: 'filter-changed', ParameterChanged: 'parameter-changed' },
      extensions: {
        dashboardContent: {
          dashboard: {
            name: 'Dashboard',
            worksheets: [],
            getParametersAsync: async () => [
              { name: 'TableauServerUsername', currentValue: { value: 'jane.doe', formattedValue: 'jane.doe' }, addEventListener: () => () => {} },
            ],
          },
        },
      },
    }
    await initTableauDashboardContext()

    const { result } = renderHook(() => useTableauAuth())
    await flush()
    expect(result.current.currentUserName).toBe('jane.doe')
  })
})

describe('useTableauAuth in snowflake-oauth mode', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_TABLEAU_AUTH_MODE', 'snowflake-oauth')
  })

  it('with no stored sid, is not ready and exposes onRetry', async () => {
    const fetchMock = routeFetch({})
    const { result } = renderHook(() => useTableauAuth())
    await flush()
    expect(result.current.ready).toBe(false)
    expect(result.current.token).toBeNull()
    expect(typeof result.current.onRetry).toBe('function')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('carries a non-null error while awaiting sign-in, not just ready=false (AppShell only renders onRetry when error is truthy)', async () => {
    routeFetch({})
    const { result } = renderHook(() => useTableauAuth())
    await flush()
    expect(result.current.loading).toBe(false)
    expect(result.current.error).toBeTruthy()
  })

  it('trades a stored live sid for an edge session; the sid never becomes the token', async () => {
    sessionStorage.setItem(SID_KEY, 'stored-sid')
    const fetchMock = routeFetch({
      '/session/oauth': (body) => {
        expect(body).toEqual({ sid: 'stored-sid' })
        return session('oauth-session')
      },
      '/api/config': () => Response.json({}),
    })
    const { result } = renderHook(() => useTableauAuth())
    await flush()
    expect(result.current.ready).toBe(true)
    expect(result.current.token).toBe('oauth-session')
    expect(paths(fetchMock)).not.toContain('/oauth/poll')
  })

  it('in direct mode (no edge) confirms the stored sid by polling and uses it as the token', async () => {
    sessionStorage.setItem(SID_KEY, 'stored-sid')
    const fetchMock = routeFetch({ '/oauth/poll': () => Response.json({ done: true }) })
    const { result } = renderHook(() => useTableauAuth())
    await flush()
    expect(result.current.token).toBe('stored-sid')
    expect(isTableauDirectMode()).toBe(true)
    expect(paths(fetchMock).slice(0, 2)).toEqual(['/session/oauth', '/oauth/poll'])
  })

  it('clears a stored sid the edge no longer knows (410) and falls back to sign-in-required', async () => {
    sessionStorage.setItem(SID_KEY, 'dead-sid')
    routeFetch({ '/session/oauth': () => Response.json({ error: 'Unknown sid' }, { status: 410 }) })
    const { result } = renderHook(() => useTableauAuth())
    await flush()
    expect(result.current.ready).toBe(false)
    expect(sessionStorage.getItem(SID_KEY)).toBeNull()
  })

  const CODE = 'k'.repeat(43)
  const postFrom = (source: unknown, origin = window.location.origin, code = CODE) =>
    window.dispatchEvent(new MessageEvent('message', {
      data: { type: 'agents-embed-oauth-complete', code },
      origin,
      source: source as Window,
    }))

  it('onRetry inits a ticket, keeps the popup opener, and mints a session only with the code the popup posts', async () => {
    const popup = { location: { href: '' }, opener: 'x' as unknown, close: vi.fn() }
    const openMock = vi.fn().mockReturnValue(popup)
    vi.stubGlobal('open', openMock)
    let secret = ''
    const bodies: Array<Record<string, unknown>> = []
    routeFetch({
      '/oauth/init': (body) => {
        expect(body.handle).toMatch(/^[0-9a-f]{64}$/)
        return Response.json({ ticket: 'tkt-1' })
      },
      '/session/oauth': (body) => {
        secret = body.sid
        bodies.push(body)
        return body.code === CODE ? session('popup-session') : Response.json({ error: 'Sign-in pending' }, { status: 409 })
      },
      '/api/config': () => Response.json({}),
    })
    vi.useFakeTimers()
    const { result } = renderHook(() => useTableauAuth())

    act(() => result.current.onRetry?.())
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(openMock.mock.calls[0]![2]).not.toContain('noopener')
    // The completion page posts its code back through window.opener.
    expect(popup.opener).toBe('x')
    expect(popup.location.href).toBe('/oauth/start?ticket=tkt-1')

    await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
    expect(bodies.at(-1)).not.toHaveProperty('code')
    expect(result.current.ready).toBe(false)

    // A code from another origin, or from a window this app did not open, is ignored.
    await act(async () => {
      postFrom(popup, 'https://evil.example')
      postFrom({}, window.location.origin)
      await vi.advanceTimersByTimeAsync(1500)
    })
    expect(bodies.every((b) => b.code === undefined)).toBe(true)
    expect(result.current.ready).toBe(false)

    await act(async () => {
      postFrom(popup)
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(bodies.at(-1)).toEqual({ sid: secret, code: CODE })
    expect(secret).toMatch(/^[A-Za-z0-9_-]{32,128}$/)
    expect(result.current.ready).toBe(true)
    expect(result.current.token).toBe('popup-session')
    expect(sessionStorage.getItem(SID_KEY)).toBe(secret)
  })

  it('onRetry stops polling and reports expiry when the edge says the flow is dead', async () => {
    const popup = { location: { href: '' }, opener: null, close: vi.fn() }
    vi.stubGlobal('open', vi.fn().mockReturnValue(popup))
    routeFetch({
      '/oauth/init': () => Response.json({ ticket: 't' }),
      '/session/oauth': () => Response.json({ error: 'Unknown sid' }, { status: 410 }),
    })
    vi.useFakeTimers()
    const { result } = renderHook(() => useTableauAuth())
    act(() => result.current.onRetry?.())
    for (let i = 0; i < 5; i++) await act(async () => { await vi.advanceTimersByTimeAsync(1600) })
    expect(result.current.loading).toBe(false)
    expect(result.current.error).toMatch(/expired/i)
    expect(popup.close).toHaveBeenCalled()
  })

  it('onRetry reports an error when /oauth/init fails', async () => {
    const popup = { location: { href: '' }, opener: null, close: vi.fn() }
    vi.stubGlobal('open', vi.fn().mockReturnValue(popup))
    routeFetch({ '/oauth/init': () => new Response(null, { status: 409 }) })
    const { result } = renderHook(() => useTableauAuth())
    act(() => result.current.onRetry?.())
    await waitFor(() => expect(result.current.error).toBeTruthy())
    expect(popup.close).toHaveBeenCalled()
  })

  it('onRetry surfaces an error when the popup is blocked', async () => {
    vi.stubGlobal('open', vi.fn().mockReturnValue(null))
    const { result } = renderHook(() => useTableauAuth())
    act(() => result.current.onRetry?.())
    expect(result.current.ready).toBe(false)
    expect(result.current.error).toMatch(/popup/i)
  })

  it('onUnauthorized refreshes the stored sid, then mints a fresh session', async () => {
    sessionStorage.setItem(SID_KEY, 'live-sid')
    let n = 0
    const fetchMock = routeFetch({
      '/session/oauth': () => session(`oauth-${++n}`),
      '/oauth/refresh': (body) => {
        expect(body).toEqual({ sid: 'live-sid' })
        return Response.json({ ok: true })
      },
      '/api/config': () => Response.json({}),
    })
    renderHook(() => useTableauAuth())
    await flush()

    let next: string | null = null
    await act(async () => { next = await tableauHostAdapter.onUnauthorized!() })
    expect(next).toBe('oauth-2')
    expect(paths(fetchMock).filter((p) => p !== '/api/config')).toEqual(['/session/oauth', '/oauth/refresh', '/session/oauth'])
  })

  it('a rejected /oauth/refresh drops the sid and returns to sign-in instead of staying ready on a dead sid', async () => {
    sessionStorage.setItem(SID_KEY, 'live-sid')
    routeFetch({ '/session/oauth': () => session('s'), '/api/config': () => Response.json({}) })
    const { result } = renderHook(() => useTableauAuth())
    await flush()
    expect(result.current.ready).toBe(true)

    routeFetch({ '/oauth/refresh': () => Response.json({}, { status: 404 }) })
    let next: string | null = 'unset'
    await act(async () => { next = await tableauHostAdapter.onUnauthorized!() })
    expect(next).toBeNull()
    expect(sessionStorage.getItem(SID_KEY)).toBeNull()
    expect(result.current).toMatchObject({ ready: false, token: null })
    expect(result.current.error).toMatch(/sign in/i)
  })
})
