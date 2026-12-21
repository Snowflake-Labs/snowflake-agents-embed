import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handleSigmaProxy, isAllowedOrigin } from './proxy'
import { signSigmaSession } from './session'
import { defaultRuntime } from '@snowflake-agents-embed/edge-core/runtime'

// The legacy sessionless tests opt out explicitly; the default is SIGMA_EDGE_SESSION=required.
const env = { SPCS_BASE: 'https://spcs.example', SPCS_PAT: 'pat', ALLOWED_ORIGIN: 'https://customer.sigma.example', SIGMA_EDGE_SESSION: 'optional' }
const reqUrl = new URL('https://edge.example/api/x')

describe('isAllowedOrigin', () => {
  it('allows only the edge origin and exact configured origins', () => {
    expect(isAllowedOrigin('https://edge.example', reqUrl, env)).toBe(true)
    expect(isAllowedOrigin('https://customer.sigma.example', reqUrl, env)).toBe(true)
    expect(isAllowedOrigin('https://evil.example', reqUrl, env)).toBe(false)
    expect(isAllowedOrigin('https://app.sigmacomputing.com', reqUrl, env)).toBe(false)
    expect(isAllowedOrigin('https://customer.sigma.example.evil.com', reqUrl, env)).toBe(false)
    expect(isAllowedOrigin('http://customer.sigma.example', reqUrl, env)).toBe(false)
  })

  it('accepts a comma-separated list and ignores malformed entries', () => {
    const multi = { ...env, ALLOWED_ORIGIN: 'https://a.example, https://b.example/path, https://c.example/' }
    expect(isAllowedOrigin('https://a.example', reqUrl, multi)).toBe(true)
    expect(isAllowedOrigin('https://c.example', reqUrl, multi)).toBe(true)
    expect(isAllowedOrigin('https://b.example', reqUrl, multi)).toBe(false)
  })

  it('allows localhost only behind the explicit dev flag', () => {
    expect(isAllowedOrigin('http://localhost:5173', reqUrl, env)).toBe(false)
    const dev = { ...env, SIGMA_ALLOW_LOCALHOST_ORIGIN: '1' }
    expect(isAllowedOrigin('http://localhost:5173', reqUrl, dev)).toBe(true)
    expect(isAllowedOrigin('http://localhost.evil.com', reqUrl, dev)).toBe(false)
  })
})

describe('handleSigmaProxy', () => {
  let upstream: ReturnType<typeof vi.fn>
  beforeEach(() => {
    upstream = vi.fn(async () => new Response('ok'))
    vi.stubGlobal('fetch', upstream)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('500s when SPCS_BASE is missing', async () => {
    const res = await handleSigmaProxy(new Request('https://edge.example/api/x'), { SPCS_BASE: '', SPCS_PAT: 'p' }, defaultRuntime)
    expect(res.status).toBe(500)
  })

  const post = (path: string, headers: Record<string, string> = {}, body = '{}') =>
    new Request(`https://edge.example${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body })

  it('proxies browser navigations to /oauth/start and /oauth/callback without an Origin', async () => {
    for (const p of ['/oauth/start?ticket=abc', '/oauth/callback?code=c&state=s']) {
      const res = await handleSigmaProxy(new Request(`https://edge.example${p}`), env, defaultRuntime)
      expect(res.status).toBe(200)
    }
    expect(upstream).toHaveBeenCalledTimes(2)
  })

  it('rejects /oauth/init, poll and refresh without an allowed Origin', async () => {
    for (const p of ['/oauth/init', '/oauth/poll', '/oauth/refresh']) {
      expect((await handleSigmaProxy(post(p), env, defaultRuntime)).status).toBe(403)
      expect((await handleSigmaProxy(post(p, { Origin: 'https://evil.example' }), env, defaultRuntime)).status).toBe(403)
    }
    expect(upstream).not.toHaveBeenCalled()
  })

  it('allows /oauth/poll from an allowed Origin', async () => {
    const res = await handleSigmaProxy(post('/oauth/poll', { Origin: 'https://customer.sigma.example' }), env, defaultRuntime)
    expect(res.status).toBe(200)
  })

  it('rejects an oversize /api body without Content-Length (streamed)', async () => {
    const big = new Uint8Array(1_000_001)
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(big)
        c.close()
      },
    })
    upstream.mockImplementation(async (r: Request) => {
      await r.arrayBuffer()
      return new Response('ok')
    })
    const res = await handleSigmaProxy(
      new Request('https://edge.example/api/x', {
        method: 'POST',
        headers: { Origin: 'https://customer.sigma.example' },
        body,
        duplex: 'half',
      } as RequestInit),
      env,
      defaultRuntime,
    )
    expect(res.status).toBe(413)
    expect(res.headers.get('connection')).toBe('close')
  })

  it('rejects an oversize /oauth body by Content-Length', async () => {
    const res = await handleSigmaProxy(
      post('/oauth/poll', { Origin: 'https://customer.sigma.example', 'Content-Length': '99999' }),
      env,
      defaultRuntime,
    )
    expect(res.status).toBe(413)
  })

  it('rejects a Sigma Cloud tenant Origin that is not configured', async () => {
    const res = await handleSigmaProxy(post('/api/x', { Origin: 'https://app.sigmacomputing.com' }), env, defaultRuntime)
    expect(res.status).toBe(403)
  })

  it('forwards the legacy user token but never a client X-Agents-Session', async () => {
    const res = await handleSigmaProxy(new Request('https://edge.example/api/config', {
      headers: { Origin: 'https://customer.sigma.example', 'X-Agents-Session': 's', 'X-User-Access-Token': 'sid' },
    }), env, defaultRuntime)
    expect(res.status).toBe(200)
    const req = upstream.mock.calls[0][0] as Request
    expect(req.headers.get('X-Agents-Session')).toBeNull()
    expect(req.headers.get('X-User-Access-Token')).toBe('sid')
    expect(req.headers.get('Authorization')).toBe('Snowflake Token="pat"')
  })

  it('attaches SIGMA_SHARED_SECRET on a same-origin GET with no Origin (workers.dev tab)', async () => {
    const patEnv = { ...env, SIGMA_AUTH_MODE: 'local-pat', SIGMA_SHARED_SECRET: 'edge-shared-secret-value' }
    const res = await handleSigmaProxy(new Request('https://edge.example/api/threads?page_size=20', {
      headers: { 'Sec-Fetch-Site': 'same-origin' },
    }), patEnv, defaultRuntime)
    expect(res.status).toBe(200)
    const req = upstream.mock.calls[0][0] as Request
    expect(req.headers.get('X-Agents-Session')).toBe('edge-shared-secret-value')
  })

  it('attaches SIGMA_SHARED_SECRET in local-pat when the browser omitted X-Agents-Session', async () => {
    const patEnv = { ...env, SIGMA_AUTH_MODE: 'local-pat', SIGMA_SHARED_SECRET: 'edge-shared-secret-value' }
    const res = await handleSigmaProxy(new Request('https://edge.example/api/threads?page_size=20', {
      headers: { Origin: 'https://customer.sigma.example' },
    }), patEnv, defaultRuntime)
    expect(res.status).toBe(200)
    const req = upstream.mock.calls[0][0] as Request
    expect(req.headers.get('X-Agents-Session')).toBe('edge-shared-secret-value')
    expect(req.headers.get('X-User-Access-Token')).toBeNull()
  })

  it('attaches SIGMA_SHARED_SECRET in keypair-service when the browser omitted X-Agents-Session', async () => {
    const kpEnv = { ...env, SIGMA_AUTH_MODE: 'keypair-service', SIGMA_SHARED_SECRET: 'edge-shared-secret-value' }
    const res = await handleSigmaProxy(new Request('https://edge.example/api/threads?page_size=20', {
      headers: { Origin: 'https://customer.sigma.example' },
    }), kpEnv, defaultRuntime)
    expect(res.status).toBe(200)
    const req = upstream.mock.calls[0][0] as Request
    expect(req.headers.get('X-Agents-Session')).toBe('edge-shared-secret-value')
  })

  it('does not attach the edge secret in snowflake-oauth (sid is required)', async () => {
    const oauthEnv = { ...env, SIGMA_AUTH_MODE: 'snowflake-oauth', SIGMA_SHARED_SECRET: 'edge-shared-secret-value' }
    await handleSigmaProxy(new Request('https://edge.example/api/threads', {
      headers: { Origin: 'https://customer.sigma.example' },
    }), oauthEnv, defaultRuntime)
    const req = upstream.mock.calls[0][0] as Request
    expect(req.headers.get('X-Agents-Session')).toBeNull()
  })

  it('replaces a client X-Agents-Session with the edge secret', async () => {
    const patEnv = { ...env, SIGMA_AUTH_MODE: 'pat', SIGMA_SHARED_SECRET: 'edge-shared-secret-value' }
    await handleSigmaProxy(new Request('https://edge.example/api/threads', {
      headers: { Origin: 'https://customer.sigma.example', 'X-Agents-Session': 'from-spa' },
    }), patEnv, defaultRuntime)
    const req = upstream.mock.calls[0][0] as Request
    expect(req.headers.get('X-Agents-Session')).toBe('edge-shared-secret-value')
  })

  it('allows GET /api/config from an opaque Sigma dialog (Origin: null)', async () => {
    const res = await handleSigmaProxy(new Request('https://edge.example/api/config', {
      headers: { Origin: 'null' },
    }), env, defaultRuntime)
    expect(res.status).toBe(200)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(upstream).toHaveBeenCalled()
  })

  it('rejects a foreign Origin', async () => {
    const res = await handleSigmaProxy(new Request('https://edge.example/api/config', {
      headers: { Origin: 'https://evil.example' },
    }), env, defaultRuntime)
    expect(res.status).toBe(403)
  })
})

describe('handleSigmaProxy edge sessions', () => {
  const SECRET = 'e'.repeat(48)
  const ORIGIN = 'https://customer.sigma.example'
  const { SIGMA_EDGE_SESSION: _optional, ...defaults } = env
  const base = { ...defaults, EDGE_SESSION_SECRET: SECRET, SIGMA_SHARED_SECRET: 'edge-shared-secret-value' }
  const oauthEnv = { ...base, SIGMA_AUTH_MODE: 'snowflake-oauth' }
  const patEnv = { ...base, SIGMA_AUTH_MODE: 'pat' }
  let upstream: ReturnType<typeof vi.fn>
  beforeEach(() => {
    upstream = vi.fn(async () => new Response('ok'))
    vi.stubGlobal('fetch', upstream)
  })
  afterEach(() => vi.unstubAllGlobals())

  const call = (e: Record<string, string>, headers: Record<string, string>, path = '/api/threads') =>
    handleSigmaProxy(new Request(`https://edge.example${path}`, { headers: { Origin: ORIGIN, ...headers } }), e, defaultRuntime)

  it('forwards the sid from an oauth session and drops a client token', async () => {
    const s = await signSigmaSession({ m: 'oauth', sid: 'sid-1' }, SECRET)
    const res = await call(oauthEnv, { 'X-Edge-Session': s, 'X-User-Access-Token': 'forged' })
    expect(res.status).toBe(200)
    const req = upstream.mock.calls[0][0] as Request
    expect(req.headers.get('X-User-Access-Token')).toBe('sid-1')
    expect(req.headers.get('X-Edge-Session')).toBeNull()
    expect(req.headers.get('X-Agents-Session')).toBeNull()
  })

  it('accepts a service session from its own origin, with only the edge secret and no user token', async () => {
    const s = await signSigmaSession({ m: 'svc', origin: ORIGIN }, SECRET)
    const res = await call(patEnv, { 'X-Edge-Session': s, 'X-User-Access-Token': 'sfpat-from-client', 'X-Agents-Session': 'x' })
    expect(res.status).toBe(200)
    const req = upstream.mock.calls[0][0] as Request
    expect(req.headers.get('X-User-Access-Token')).toBeNull()
    expect(req.headers.get('X-Agents-Session')).toBe('edge-shared-secret-value')
  })

  it('401s a forged session, a cross-mode session and a session from another origin, before SPCS', async () => {
    const svc = await signSigmaSession({ m: 'svc', origin: 'https://edge.example' }, SECRET)
    const oauth = await signSigmaSession({ m: 'oauth', sid: 'sid-1' }, SECRET)
    const other = await signSigmaSession({ m: 'oauth', sid: 'sid-1' }, 'o'.repeat(48))
    for (const [e, s] of [[patEnv, svc], [patEnv, oauth], [oauthEnv, svc], [oauthEnv, other], [oauthEnv, 'garbage']] as const) {
      const res = await call(e, { 'X-Edge-Session': s })
      expect(res.status).toBe(401)
      expect(await res.json()).toEqual({ error: 'Unauthorized' })
    }
    const noSecret = await call({ ...oauthEnv, EDGE_SESSION_SECRET: '' }, { 'X-Edge-Session': oauth })
    expect(noSecret.status).toBe(401)
    expect(upstream).not.toHaveBeenCalled()
  })

  it('by default (required), 401s a sessionless /api call but keeps /api/config and /oauth open', async () => {
    const req = oauthEnv
    expect((await call(req, { 'X-User-Access-Token': 'sid-1' })).status).toBe(401)
    expect(upstream).not.toHaveBeenCalled()
    expect((await call(req, {}, '/api/config')).status).toBe(200)
    const poll = new Request('https://edge.example/oauth/poll', { method: 'POST', headers: { Origin: ORIGIN }, body: '{}' })
    expect((await handleSigmaProxy(poll, req, defaultRuntime)).status).toBe(200)
  })

  it('in required mode without EDGE_SESSION_SECRET, answers 500', async () => {
    const res = await call({ ...oauthEnv, EDGE_SESSION_SECRET: '', SIGMA_EDGE_SESSION: 'required' }, {})
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'Proxy misconfigured: missing EDGE_SESSION_SECRET' })
  })

  it('treats only an explicit optional as optional; any other value requires a session', async () => {
    for (const v of ['required', '', ' ', 'Optional', 'yes']) {
      expect((await call({ ...patEnv, SIGMA_EDGE_SESSION: v }, {})).status, JSON.stringify(v)).toBe(401)
    }
    expect((await call({ ...patEnv, SIGMA_EDGE_SESSION: 'optional' }, {})).status).toBe(200)
  })

  it('refuses a service session presented with no Origin unless it is a same-origin read from this edge', async () => {
    const mine = await signSigmaSession({ m: 'svc', origin: 'https://edge.example' }, SECRET)
    const theirs = await signSigmaSession({ m: 'svc', origin: ORIGIN }, SECRET)
    const bare = (s: string, init: RequestInit & { headers?: Record<string, string> } = {}) =>
      handleSigmaProxy(new Request('https://edge.example/api/threads', { ...init, headers: { 'X-Edge-Session': s, ...init.headers } }), patEnv, defaultRuntime)
    // A non-browser client replaying a stolen session simply omits Origin.
    expect((await bare(theirs, { headers: { 'Sec-Fetch-Site': 'same-origin' } })).status).toBe(401)
    expect((await bare(mine)).status, 'no Sec-Fetch-Site').toBe(403)
    expect((await bare(mine, { headers: { 'Sec-Fetch-Site': 'same-origin' } })).status).toBe(200)
    expect(upstream).toHaveBeenCalledTimes(1)
  })

  it('404s /api/token and its encoded variants before authentication', async () => {
    const s = await signSigmaSession({ m: 'svc', origin: ORIGIN }, SECRET)
    for (const p of ['/api/token', '/api/token/exchange', '/api/%74oken', '/API/TOKEN', '/api//token']) {
      const res = await call(patEnv, { 'X-Edge-Session': s }, p)
      expect(res.status, p).toBe(404)
    }
    expect(upstream).not.toHaveBeenCalled()
  })
})
