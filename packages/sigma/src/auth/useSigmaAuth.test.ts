import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'
import { useSigmaAuth, SID_KEY } from './useSigmaAuth'
import { getCachedCeiling, resetCachedCeiling } from '@snowflake-agents-embed/chat-core/writeback'
import { adapter, isSigmaDirectMode, setOnUnauthorized, setSigmaDirectMode } from '../host/hostAdapter'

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
  resetCachedCeiling()
  setSigmaDirectMode(false)
  vi.stubEnv('VITE_SIGMA_AUTH_MODE', 'pat')
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  setOnUnauthorized(undefined)
  setSigmaDirectMode(false)
})

describe('useSigmaAuth in pat mode', () => {
  it('mints an edge session on mount and becomes ready with it as the token', async () => {
    const fetchMock = routeFetch({ '/session/service': () => session('svc-session', 3600) })
    const { result } = renderHook(() => useSigmaAuth())
    expect(result.current.ready).toBe(false)
    await flush()
    expect(result.current).toMatchObject({ token: 'svc-session', ready: true, error: null })
    expect(paths(fetchMock)).toEqual(['/session/service', '/api/config'])
    expect(isSigmaDirectMode()).toBe(false)
  })

  it('falls back to direct mode (ready, no token) when there is no edge', async () => {
    routeFetch({})
    const { result } = renderHook(() => useSigmaAuth())
    await flush()
    expect(result.current).toEqual({ token: null, ready: true, loading: false, error: null })
    expect(isSigmaDirectMode()).toBe(true)
  })

  it('a production build treats a missing edge (404) as a connect error, never direct mode', async () => {
    vi.stubEnv('DEV', false)
    routeFetch({})
    const { result } = renderHook(() => useSigmaAuth())
    await flush()
    expect(result.current.ready).toBe(false)
    expect(result.current.error).toMatch(/connect/i)
    expect(isSigmaDirectMode()).toBe(false)
  })

  it('a production build with VITE_SIGMA_ALLOW_DIRECT=1 (the harness bundle) may fall back to direct mode', async () => {
    vi.stubEnv('DEV', false)
    vi.stubEnv('VITE_SIGMA_ALLOW_DIRECT', '1')
    routeFetch({})
    const { result } = renderHook(() => useSigmaAuth())
    await flush()
    expect(result.current.ready).toBe(true)
    expect(isSigmaDirectMode()).toBe(true)
  })

  it('surfaces an error and a retry when the edge refuses the session', async () => {
    routeFetch({ '/session/service': () => Response.json({ error: 'Forbidden origin' }, { status: 403 }) })
    const { result } = renderHook(() => useSigmaAuth())
    await flush()
    expect(result.current.ready).toBe(false)
    expect(result.current.error).toMatch(/connect/i)
    expect(typeof result.current.onRetry).toBe('function')
  })

  it('re-mints the session on a 401 through onUnauthorized', async () => {
    let n = 0
    routeFetch({ '/session/service': () => session(`svc-${++n}`, 3600) })
    renderHook(() => useSigmaAuth())
    await flush()
    let next: string | null = null
    await act(async () => { next = await adapter.onUnauthorized!() })
    expect(next).toBe('svc-2')
  })
})

describe('admin ceiling before ready', () => {
  const allow = { allowWriteback: true, allowedKinds: ['setControl', 'clearControl'] }

  it('pat mode loads the ceiling with the new session before going ready', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    const seen: (string | null)[] = []
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url, 'http://localhost').pathname
      if (path === '/session/service') return session('svc-session')
      if (path === '/api/config') {
        seen.push(new Headers(init?.headers).get('X-Edge-Session'))
        await gate
        return Response.json(allow)
      }
      return new Response('Not Found', { status: 404 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const { result } = renderHook(() => useSigmaAuth())
    await flush()
    expect(result.current.ready).toBe(false)
    release()
    await flush()
    expect(result.current.ready).toBe(true)
    expect(getCachedCeiling().allowWriteback).toBe(true)
    expect(seen).toEqual(['svc-session'])
  })

  it('oauth mode keeps loading (no sign-in prompt) until the ceiling is in', async () => {
    vi.stubEnv('VITE_SIGMA_AUTH_MODE', 'snowflake-oauth')
    sessionStorage.setItem(SID_KEY, 'stored-sid')
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    routeFetch({
      '/session/oauth': () => session('oauth-session'),
      '/api/config': async () => { await gate; return Response.json(allow) },
    })
    const { result } = renderHook(() => useSigmaAuth())
    await flush()
    expect(result.current).toMatchObject({ ready: false, loading: true })
    release()
    await flush()
    expect(result.current).toMatchObject({ ready: true, token: 'oauth-session' })
    expect(getCachedCeiling().allowWriteback).toBe(true)
  })

  it('goes ready on the cached ceiling when /api/config never answers', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const path = new URL(url, 'http://localhost').pathname
      if (path === '/session/service') return session('svc-session')
      return new Promise<Response>(() => {})
    }))
    const { result } = renderHook(() => useSigmaAuth())
    await flush()
    expect(result.current.ready).toBe(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    await flush()
    expect(result.current.ready).toBe(true)
    expect(getCachedCeiling().allowWriteback).toBe(false)
  })
})

describe('useSigmaAuth in snowflake-oauth mode', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_SIGMA_AUTH_MODE', 'snowflake-oauth')
  })

  it('with no stored sid, is not ready, carries an error and exposes onRetry', async () => {
    const fetchMock = routeFetch({})
    const { result } = renderHook(() => useSigmaAuth())
    await flush()
    expect(result.current.ready).toBe(false)
    expect(result.current.token).toBeNull()
    expect(result.current.loading).toBe(false)
    expect(result.current.error).toBeTruthy()
    expect(typeof result.current.onRetry).toBe('function')
    expect(fetchMock).not.toHaveBeenCalled()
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
    const { result } = renderHook(() => useSigmaAuth())
    await flush()
    expect(result.current.ready).toBe(true)
    expect(result.current.token).toBe('oauth-session')
    expect(paths(fetchMock)).not.toContain('/oauth/poll')
  })

  it('in direct mode (no edge) confirms the stored sid by polling and uses it as the token', async () => {
    sessionStorage.setItem(SID_KEY, 'stored-sid')
    const fetchMock = routeFetch({ '/oauth/poll': () => Response.json({ done: true }) })
    const { result } = renderHook(() => useSigmaAuth())
    await flush()
    expect(result.current.token).toBe('stored-sid')
    expect(isSigmaDirectMode()).toBe(true)
    expect(adapter.headers('stored-sid')).toMatchObject({ 'X-User-Access-Token': 'stored-sid' })
    expect(paths(fetchMock).slice(0, 2)).toEqual(['/session/oauth', '/oauth/poll'])
  })

  it('a production build treats a missing edge (404) as a dead sid and never sends the sid itself', async () => {
    vi.stubEnv('DEV', false)
    sessionStorage.setItem(SID_KEY, 'stored-sid')
    const fetchMock = routeFetch({ '/oauth/poll': () => Response.json({ done: true }) })
    const { result } = renderHook(() => useSigmaAuth())
    await flush()
    expect(result.current.ready).toBe(false)
    expect(result.current.token).toBeNull()
    expect(result.current.error).toMatch(/sign in/i)
    expect(isSigmaDirectMode()).toBe(false)
    expect(sessionStorage.getItem(SID_KEY)).toBeNull()
    expect(paths(fetchMock)).not.toContain('/oauth/poll')
  })

  it('clears a stored sid the edge no longer knows (410) and falls back to sign-in-required', async () => {
    sessionStorage.setItem(SID_KEY, 'dead-sid')
    routeFetch({ '/session/oauth': () => Response.json({ error: 'Unknown sid' }, { status: 410 }) })
    const { result } = renderHook(() => useSigmaAuth())
    await flush()
    expect(result.current.ready).toBe(false)
    expect(sessionStorage.getItem(SID_KEY)).toBeNull()
  })

  it('onRetry inits a ticket, navigates the popup, mints a session with the popup\'s code, then stores the sid', async () => {
    const CODE = 'k'.repeat(43)
    const postFrom = (source: unknown, origin = window.location.origin) =>
      window.dispatchEvent(new MessageEvent('message', {
        data: { type: 'agents-embed-oauth-complete', code: CODE },
        origin,
        source: source as Window,
      }))
    const popup = { location: { href: '' }, opener: 'x' as unknown, close: vi.fn() }
    const openMock = vi.fn().mockReturnValue(popup)
    vi.stubGlobal('open', openMock)
    let secret = ''
    let lastBody: Record<string, unknown> = {}
    let initBody: Record<string, unknown> = {}
    routeFetch({
      '/oauth/init': (body) => {
        initBody = body
        return Response.json({ ticket: 'tkt-1' })
      },
      '/session/oauth': (body) => {
        secret = body.sid
        lastBody = body
        return body.code === CODE ? session('popup-session') : Response.json({ error: 'Sign-in pending' }, { status: 409 })
      },
      '/api/config': () => Response.json({}),
    })
    vi.useFakeTimers()
    const { result } = renderHook(() => useSigmaAuth())

    act(() => result.current.onRetry?.())
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(openMock.mock.calls[0]![2]).not.toContain('noopener')
    expect(popup.opener).toBe('x')
    expect(popup.location.href).toBe('/oauth/start?ticket=tkt-1')
    expect(initBody.handle).toMatch(/^[0-9a-f]{64}$/)
    expect(initBody).not.toHaveProperty('sigmaUser')

    await act(async () => {
      // Wrong origin or a window the plugin did not open: ignored.
      postFrom(popup, 'https://evil.example')
      postFrom({})
      await vi.advanceTimersByTimeAsync(1500)
    })
    expect(lastBody).not.toHaveProperty('code')
    expect(result.current.ready).toBe(false)
    await act(async () => {
      postFrom(popup)
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(lastBody).toEqual({ sid: secret, code: CODE })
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
    const { result } = renderHook(() => useSigmaAuth())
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
    const { result } = renderHook(() => useSigmaAuth())
    act(() => result.current.onRetry?.())
    await waitFor(() => expect(result.current.error).toBeTruthy())
    expect(popup.close).toHaveBeenCalled()
  })

  it('onRetry reports an error when the sign-in service is unreachable', async () => {
    const popup = { location: { href: '' }, opener: null, close: vi.fn() }
    vi.stubGlobal('open', vi.fn().mockReturnValue(popup))
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
    const { result } = renderHook(() => useSigmaAuth())
    act(() => result.current.onRetry?.())
    await waitFor(() => expect(result.current.error).toMatch(/reach/i))
  })

  it('onRetry surfaces an error when the popup is blocked', async () => {
    vi.stubGlobal('open', vi.fn().mockReturnValue(null))
    const { result } = renderHook(() => useSigmaAuth())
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
    renderHook(() => useSigmaAuth())
    await flush()

    let next: string | null = null
    await act(async () => { next = await adapter.onUnauthorized!() })
    expect(next).toBe('oauth-2')
    expect(paths(fetchMock).filter((p) => p !== '/api/config')).toEqual(['/session/oauth', '/oauth/refresh', '/session/oauth'])
  })

  it('a rejected /oauth/refresh drops the sid and returns to sign-in instead of staying ready on a dead sid', async () => {
    sessionStorage.setItem(SID_KEY, 'live-sid')
    routeFetch({ '/session/oauth': () => session('s'), '/api/config': () => Response.json({}) })
    const { result } = renderHook(() => useSigmaAuth())
    await flush()
    expect(result.current.ready).toBe(true)

    routeFetch({ '/oauth/refresh': () => Response.json({}, { status: 404 }) })
    let next: string | null = 'unset'
    await act(async () => { next = await adapter.onUnauthorized!() })
    expect(next).toBeNull()
    expect(sessionStorage.getItem(SID_KEY)).toBeNull()
    expect(result.current).toMatchObject({ ready: false, token: null })
    expect(result.current.error).toMatch(/sign in/i)
  })
})
