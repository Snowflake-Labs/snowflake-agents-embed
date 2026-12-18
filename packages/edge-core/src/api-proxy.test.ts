import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { allowedOrigins, forwardToSpcs, missingSpcsConfig, normalizeOrigin } from './api-proxy'
import { defaultRuntime } from './runtime'

const ORIGIN = 'https://tab.example.com'
const env = { SPCS_BASE: 'https://spcs.example.com', SPCS_PAT: 'pat-value' }

let upstream: ReturnType<typeof vi.fn>

beforeEach(() => {
  upstream = vi.fn(async () => new Response('ok', { headers: { 'Set-Cookie': 'x', 'Content-Type': 'text/plain' } }))
  vi.stubGlobal('fetch', upstream)
})
afterEach(() => vi.unstubAllGlobals())

describe('normalizeOrigin', () => {
  it('accepts a bare https origin', () => {
    expect(normalizeOrigin('https://extra.example')).toBe('https://extra.example')
  })
  it.each(['http://x.example', 'https://user:pass@x.example', 'https://*.example', 'not-a-url', 'https://x.example/path'])(
    'rejects %s',
    (value) => {
      expect(normalizeOrigin(value)).toBeNull()
    },
  )
})

describe('allowedOrigins', () => {
  it('always includes the request origin and an optional extra https origin', () => {
    const url = new URL(`${ORIGIN}/api/x`)
    expect([...allowedOrigins(url, {})]).toEqual([ORIGIN])
    expect(allowedOrigins(url, { ALLOWED_ORIGIN: 'https://extra.example' }).has('https://extra.example')).toBe(true)
  })
})

describe('missingSpcsConfig', () => {
  it('reports the first missing required secret', async () => {
    expect(await missingSpcsConfig({ SPCS_BASE: '', SPCS_PAT: 'p' })!.json()).toEqual({
      error: 'Proxy misconfigured: missing SPCS_BASE',
    })
    expect(await missingSpcsConfig({ SPCS_BASE: 'https://x', SPCS_PAT: '' })!.json()).toEqual({
      error: 'Proxy misconfigured: missing SPCS_PAT',
    })
    expect(missingSpcsConfig(env)).toBeNull()
  })
})

describe('forwardToSpcs', () => {
  it('attaches the PAT, strips cookies, and injects the user token', async () => {
    const request = new Request(`${ORIGIN}/api/config`, {
      method: 'GET',
      headers: { cookie: 'session=1', host: 'evil', 'x-forwarded-for': '1.2.3.4', accept: 'application/json' },
    })
    const res = await forwardToSpcs({ request, env, userToken: 'user-tok' })
    expect(res.status).toBe(200)
    expect(res.headers.get('Set-Cookie')).toBeNull()
    const req = upstream.mock.calls[0][0] as Request
    expect(req.url).toBe('https://spcs.example.com/api/config')
    expect(req.headers.get('Authorization')).toBe('Snowflake Token="pat-value"')
    expect(req.headers.get('X-User-Access-Token')).toBe('user-tok')
    expect(req.headers.get('cookie')).toBeNull()
    expect(req.headers.get('host')).toBeNull()
    expect(req.headers.get('x-forwarded-for')).toBeNull()
  })

  it('forwards to upstreamPath when given, keeping the query', async () => {
    const request = new Request(`${ORIGIN}/session/oauth?x=1`, { method: 'GET' })
    await forwardToSpcs({ request, env, upstreamPath: '/oauth/poll' })
    expect((upstream.mock.calls[0][0] as Request).url).toBe('https://spcs.example.com/oauth/poll?x=1')
  })

  it('turns an upstream redirect into 502 so tokens are never replayed', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 302, headers: { Location: 'https://evil' } })))
    const request = new Request(`${ORIGIN}/api/x`, { method: 'GET' })
    const res = await forwardToSpcs({ request, env, rt: defaultRuntime })
    expect(res.status).toBe(502)
  })

  it('oauthNavigation relays an https redirect and only the bind cookie, in both directions', async () => {
    const upstream = vi.fn(async (_r: Request) => {
      const h = new Headers({ Location: 'https://acct.snowflakecomputing.com/oauth/authorize?x=1' })
      h.append('Set-Cookie', 'agents_oauth_bind=abc; Path=/oauth; HttpOnly')
      h.append('Set-Cookie', 'other=1')
      return new Response(null, { status: 302, headers: h })
    })
    vi.stubGlobal('fetch', upstream)
    const request = new Request(`${ORIGIN}/oauth/start?ticket=t`, { headers: { Cookie: 'agents_oauth_bind=abc; session=zzz' } })
    const res = await forwardToSpcs({ request, env, rt: defaultRuntime, oauthNavigation: true })
    expect(res.status).toBe(302)
    expect(res.headers.get('Location')).toBe('https://acct.snowflakecomputing.com/oauth/authorize?x=1')
    expect(res.headers.getSetCookie()).toEqual(['agents_oauth_bind=abc; Path=/oauth; HttpOnly'])
    expect((upstream.mock.calls[0][0] as Request).headers.get('cookie')).toBe('agents_oauth_bind=abc')
  })

  it('oauthNavigation still rejects a non-https redirect', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 302, headers: { Location: 'http://evil' } })))
    const res = await forwardToSpcs({ request: new Request(`${ORIGIN}/oauth/start?ticket=t`), env, rt: defaultRuntime, oauthNavigation: true })
    expect(res.status).toBe(502)
  })
})
