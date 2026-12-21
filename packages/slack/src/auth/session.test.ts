import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  currentDeepLink, parseDeepLink, refreshSession, SessionGoneError, SIGN_IN_PATH, startSignIn,
  redeemCode, storedSession, storeSession, takeCodeFromHash,
} from './session.js'

function fakeLocation(over: Partial<Location>): Location {
  return { hash: '', search: '', pathname: '/', assign: vi.fn(), ...over } as unknown as Location
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('takeCodeFromHash', () => {
  it('returns the code and strips the fragment', () => {
    const hist = { replaceState: vi.fn() } as unknown as History
    const loc = fakeLocation({ hash: '#code=abc.def', pathname: '/', search: '?thread=4' })
    expect(takeCodeFromHash(loc, hist)).toBe('abc.def')
    expect(hist.replaceState).toHaveBeenCalledWith(null, '', '/?thread=4')
  })

  it('ignores a fragment without a code and leaves history alone', () => {
    const hist = { replaceState: vi.fn() } as unknown as History
    expect(takeCodeFromHash(fakeLocation({ hash: '#es=old' }), hist)).toBeNull()
    expect(takeCodeFromHash(fakeLocation({ hash: '' }), hist)).toBeNull()
    expect(hist.replaceState).not.toHaveBeenCalled()
  })
})

describe('redeemCode', () => {
  it('posts the code and maps a refusal to SessionGoneError', async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ session: 's', expiresIn: 60 })))
    vi.stubGlobal('fetch', fetchFn)
    expect(await redeemCode('c')).toEqual({ session: 's', expiresIn: 60 })
    expect(fetchFn).toHaveBeenCalledWith('/session/redeem', expect.objectContaining({ method: 'POST', body: '{"code":"c"}' }))
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })))
    await expect(redeemCode('c')).rejects.toBeInstanceOf(SessionGoneError)
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })))
    await expect(redeemCode('c')).rejects.not.toBeInstanceOf(SessionGoneError)
  })
})

describe('storeSession', () => {
  it('round-trips and clears', () => {
    storeSession('s1')
    expect(storedSession()).toBe('s1')
    storeSession(null)
    expect(storedSession()).toBeNull()
  })
})

describe('deep links', () => {
  it('parses agent and a positive integer thread', () => {
    expect(parseDeepLink('?thread=42&agent=DB.SCHEMA.AGENT')).toEqual({ agentFqn: 'DB.SCHEMA.AGENT', threadId: 42 })
  })

  it('rejects junk thread ids', () => {
    expect(parseDeepLink('?thread=-1')).toEqual({})
    expect(parseDeepLink('?thread=1.5')).toEqual({})
    expect(parseDeepLink('?thread=abc')).toEqual({})
  })

  it('parks the query string across sign-in and restores it once', () => {
    const out = fakeLocation({ search: '?thread=7&agent=A.B.C' })
    startSignIn(out)
    expect(out.assign).toHaveBeenCalledWith(SIGN_IN_PATH)
    const back = fakeLocation({ search: '' })
    expect(currentDeepLink(back)).toEqual({ threadId: 7, agentFqn: 'A.B.C' })
    expect(currentDeepLink(back)).toEqual({})
  })

  it('prefers the live query string', () => {
    expect(currentDeepLink(fakeLocation({ search: '?thread=3' }))).toEqual({ threadId: 3 })
  })
})

describe('refreshSession', () => {
  it('posts the current session and returns the new one', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ session: 'n', expiresIn: 3600, userName: 'Ada' })))
    vi.stubGlobal('fetch', fetchMock)
    await expect(refreshSession('old')).resolves.toEqual({ session: 'n', expiresIn: 3600, userName: 'Ada' })
    const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(path).toBe('/session/refresh')
    expect((init.headers as Record<string, string>)['X-Edge-Session']).toBe('old')
  })

  it('maps 401 to SessionGoneError and 5xx to a plain error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })))
    await expect(refreshSession('x')).rejects.toBeInstanceOf(SessionGoneError)
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })))
    const err = await refreshSession('x').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    expect(err).not.toBeInstanceOf(SessionGoneError)
  })

  it('rejects a body with no session', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')))
    await expect(refreshSession('x')).rejects.toThrow('no session')
  })
})
