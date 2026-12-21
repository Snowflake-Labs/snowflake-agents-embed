/**
 * edge-local (every PR): the real Node edge process in front of a stub SPCS upstream.
 * Same IDs as auth/edge-security.spec.ts for X1-X5, plus what only a local upstream can observe:
 * header stripping, PAT custody, client IP hops, SSE streaming, OAuth relay and static traversal.
 */
import { expect, test } from '@playwright/test'
import {
  ALLOWED, DONE_SID, OUTSIDE_SECRET, PENDING_SID, SSE_GAP_MS, STUB_EDGE_SECRET, STUB_PAT, STUB_SHARED_SECRET,
  bootFailure, makeDistRoot, startEdge, startUpstream, type Edge, type Upstream,
} from './stack.js'

let up: Upstream
// pat and oauth opt into the legacy sessionless mode so the forwarding tests can call /api directly.
let pat: Edge // SIGMA_AUTH_MODE=pat, TRUSTED_PROXY_HOPS=0, SIGMA_EDGE_SESSION=optional
let oauth: Edge // snowflake-oauth, TRUSTED_PROXY_HOPS=1, custom frame-ancestors, SIGMA_EDGE_SESSION=optional
let strict: Edge // pat, SIGMA_EDGE_SESSION=required
let dflt: Edge // pat, SIGMA_EDGE_SESSION unset (the default)
let dist: ReturnType<typeof makeDistRoot>

test.describe.configure({ mode: 'default' })

test.beforeAll(async () => {
  up = await startUpstream()
  dist = makeDistRoot()
  const common = { SPCS_BASE: up.base, SPCS_PAT: STUB_PAT, ALLOWED_ORIGIN: ALLOWED, TAB_DIST_ROOT: dist.root, EDGE_SESSION_SECRET: STUB_EDGE_SECRET }
  const service = { ...common, SIGMA_AUTH_MODE: 'pat', SIGMA_SHARED_SECRET: STUB_SHARED_SECRET }
  ;[pat, oauth, strict, dflt] = await Promise.all([
    startEdge({ ...service, SIGMA_EDGE_SESSION: 'optional' }),
    startEdge({
      ...common, SIGMA_AUTH_MODE: 'snowflake-oauth', SIGMA_EDGE_SESSION: 'optional',
      TRUSTED_PROXY_HOPS: '1', SIGMA_FRAME_ANCESTORS: 'https://custom.example.com',
    }),
    startEdge({ ...service, SIGMA_EDGE_SESSION: 'required' }),
    startEdge(service),
  ])
})

test.afterAll(async () => {
  await Promise.all([pat?.stop(), oauth?.stop(), strict?.stop(), dflt?.stop()])
  await up?.close()
  dist?.cleanup()
})

/** The upstream's record of the last request whose path starts with `prefix`. */
const lastSeen = (prefix: string) => [...up.seen].reverse().find((s) => s.path.startsWith(prefix))

const postJson = (edge: Edge, path: string, body: unknown, origin: string | null = ALLOWED) =>
  fetch(edge.origin + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(origin ? { Origin: origin } : {}) },
    body: JSON.stringify(body),
  })

/** Mint a service session on `edge` for the allowed origin. */
async function serviceSession(edge: Edge): Promise<string> {
  const res = await postJson(edge, '/session/service', {})
  expect(res.status).toBe(200)
  const { session, expiresIn } = (await res.json()) as { session: string; expiresIn: number }
  expect(expiresIn).toBeGreaterThan(0)
  return session
}

test.describe('X edge security', () => {
  test('X1 a foreign Origin is 403 and never reaches SPCS; the allowed origin is echoed on /api/config', async () => {
    const before = up.seen.length
    for (const path of ['/api/config', '/api/agents']) {
      const res = await fetch(pat.origin + path, { headers: { Origin: 'https://evil.example' } })
      expect(res.status, path).toBe(403)
    }
    const post = await fetch(pat.origin + '/api/agent/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    expect(post.status, 'POST with no Origin').toBe(403)
    expect(up.seen.length).toBe(before)

    const ok = await fetch(pat.origin + '/api/config', { headers: { Origin: ALLOWED } })
    expect(ok.status).toBe(200)
    expect(ok.headers.get('access-control-allow-origin')).toBe(ALLOWED)
    expect(ok.headers.get('vary') ?? '').toMatch(/Origin/)
    // A sandboxed plugin iframe sends Origin: null; the config read is still allowed, nothing else is.
    const opaque = await fetch(pat.origin + '/api/config', { headers: { Origin: 'null' } })
    expect(opaque.status).toBe(200)
    expect((await fetch(pat.origin + '/api/agents', { headers: { Origin: 'null' } })).status).toBe(403)
    // Same-origin (the edge's own PUBLIC_ORIGIN) is always allowed.
    expect((await fetch(pat.origin + '/api/agents', { headers: { Origin: pat.origin } })).status).toBe(200)
  })

  test('X2 /api/token is 404 after canonicalization and never reaches SPCS', async () => {
    const before = up.seen.length
    for (const path of ['/api/token', '/api/token/x', '/api/token/exch%61nge', '/API/TOKEN/X/', '/api/%74oken', '/api//token', '/api/%2574oken']) {
      const res = await fetch(pat.origin + path, { method: 'POST', headers: { Origin: ALLOWED, 'content-type': 'application/json' }, body: '{}' })
      expect(res.status, path).toBe(404)
    }
    expect(up.seen.length).toBe(before)
    const bad = await fetch(pat.origin + '/api/%E0%A4%A', { headers: { Origin: ALLOWED } })
    expect(bad.status, 'undecodable path').toBe(400)
  })

  test('X3 oversize bodies are 413 before reaching SPCS', async () => {
    const before = up.seen.length
    const post = (path: string, bytes: number) =>
      fetch(pat.origin + path, { method: 'POST', headers: { Origin: ALLOWED, 'content-type': 'application/json' }, body: 'x'.repeat(bytes) })
    const big = await post('/api/config', 1_000_001)
    expect(big.status).toBe(413)
    // The unread body poisons the socket; the edge must not invite keep-alive reuse.
    expect(big.headers.get('connection')).toBe('close')
    expect((await post('/oauth/poll', 4097)).status).toBe(413)
    expect(up.seen.length).toBe(before)
    expect((await post('/oauth/poll', 4096)).status).toBe(200)
  })

  test('X4 pages and API responses carry the Sigma CSP, nosniff and HSTS', async () => {
    for (const path of ['/', '/api/config']) {
      const res = await fetch(pat.origin + path, { headers: { Origin: ALLOWED } })
      const csp = res.headers.get('content-security-policy') ?? ''
      expect(csp, path).toContain('frame-ancestors https://app.sigmacomputing.com https://*.sigmacomputing.com')
      expect(csp, path).toContain("script-src 'self'")
      expect(csp, path).not.toMatch(/localhost/)
      expect(res.headers.get('strict-transport-security') ?? '', path).toMatch(/max-age=/)
      expect(res.headers.get('x-content-type-options'), path).toBe('nosniff')
    }
    const custom = await fetch(oauth.origin + '/')
    expect(custom.headers.get('content-security-policy')).toContain('frame-ancestors https://custom.example.com')
  })

  test('X5 /healthz is 200 ok and is not proxied', async () => {
    const before = up.seen.length
    const res = await fetch(pat.origin + '/healthz')
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('ok')
    expect(up.seen.length).toBe(before)
  })
})

test.describe('E forwarding', () => {
  test('E1 the edge attaches the service PAT and drops client credentials and hop headers', async () => {
    const session = await serviceSession(pat)
    const res = await fetch(pat.origin + '/api/agents?x=1', {
      headers: {
        Origin: ALLOWED,
        Accept: 'application/json',
        'x-request-id': 'client-req-1',
        Authorization: 'Bearer client-supplied',
        Cookie: 'agents_oauth_bind=client; other=1',
        'x-forwarded-for': '9.9.9.9',
        'x-forwarded-host': 'evil.example',
        forwarded: 'for=9.9.9.9',
        'x-agents-client-ip': '9.9.9.9',
        'x-edge-session': session,
        'x-bot-auth': 'client-bot',
        'x-internal': 'nope',
      },
    })
    expect(res.status).toBe(200)
    const s = lastSeen('/api/agents')!
    expect(s.path).toBe('/api/agents?x=1')
    expect(s.headers.authorization).toBe(`Snowflake Token="${STUB_PAT}"`)
    expect(s.headers.accept).toBe('application/json')
    expect(s.headers['x-request-id']).toBe('client-req-1')
    for (const h of ['cookie', 'x-forwarded-for', 'x-forwarded-host', 'forwarded', 'x-edge-session', 'x-bot-auth', 'x-internal', 'origin']) {
      expect(s.headers[h], h).toBeUndefined()
    }
    expect(s.headers['x-agents-client-ip']).toBe('127.0.0.1')
  })

  test('E2 upstream response headers are allow-listed; the PAT never comes back', async () => {
    const res = await fetch(pat.origin + '/api/agents', { headers: { Origin: ALLOWED } })
    expect(res.headers.get('x-request-id')).toBe('upstream-req-1')
    expect(res.headers.get('content-type')).toMatch(/application\/json/)
    expect(res.headers.get('set-cookie')).toBeNull()
    expect(res.headers.get('x-internal-debug')).toBeNull()
    expect(res.headers.get('server')).toBeNull()
    expect(JSON.stringify([...res.headers]) + (await res.text())).not.toContain(STUB_PAT)
  })

  test('E3 pat mode injects the shared secret over any client value; oauth mode injects nothing', async () => {
    await fetch(pat.origin + '/api/agents', { headers: { Origin: ALLOWED } })
    expect(lastSeen('/api/agents')!.headers['x-agents-session']).toBe(STUB_SHARED_SECRET)
    await fetch(pat.origin + '/api/agents', { headers: { Origin: ALLOWED, 'x-agents-session': 'client-sid' } })
    expect(lastSeen('/api/agents')!.headers['x-agents-session']).toBe(STUB_SHARED_SECRET)
    await fetch(oauth.origin + '/api/agents', { headers: { Origin: ALLOWED, 'x-agents-session': 'client-sid' } })
    expect(lastSeen('/api/agents')!.headers['x-agents-session']).toBeUndefined()
  })

  test('E4 TRUSTED_PROXY_HOPS picks the client IP from X-Forwarded-For; 0 ignores it', async () => {
    const ip = async (edge: Edge, xff?: string) => {
      await fetch(edge.origin + '/api/agents', { headers: { Origin: ALLOWED, ...(xff ? { 'x-forwarded-for': xff } : {}) } })
      return lastSeen('/api/agents')!.headers['x-agents-client-ip']
    }
    expect(await ip(oauth, '1.2.3.4, 5.6.7.8')).toBe('5.6.7.8')
    expect(await ip(oauth)).toBe('127.0.0.1')
    expect(await ip(pat, '1.2.3.4, 5.6.7.8')).toBe('127.0.0.1')
  })

  test('E5 SSE streams through without buffering', async () => {
    const started = Date.now()
    const res = await fetch(pat.origin + '/api/stream', { method: 'POST', headers: { Origin: ALLOWED, 'content-type': 'application/json' }, body: '{}' })
    expect(res.headers.get('content-type')).toMatch(/text\/event-stream/)
    expect(res.headers.get('x-accel-buffering')).toBe('no')
    const reader = res.body!.getReader()
    const arrivals: number[] = []
    let text = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      arrivals.push(Date.now() - started)
      text += new TextDecoder().decode(value)
    }
    expect(text).toContain('event: done')
    expect(text.match(/event: ping/g)).toHaveLength(4)
    // A buffered edge would deliver everything in one read at the end.
    expect(arrivals.length).toBeGreaterThanOrEqual(3)
    expect(arrivals[0]).toBeLessThan(arrivals.at(-1)! - 2 * SSE_GAP_MS)
  })

  test('E6 an upstream redirect on /api is a 502, never followed', async () => {
    const res = await fetch(pat.origin + '/api/redirect', { headers: { Origin: ALLOWED }, redirect: 'manual' })
    expect(res.status).toBe(502)
    expect(res.headers.get('location')).toBeNull()
  })

  test('E7 the OAuth popup relays only the bind cookie and an https Location', async () => {
    const start = await fetch(oauth.origin + '/oauth/start?ticket=t1', { redirect: 'manual', headers: { Cookie: 'agents_oauth_bind=prev; other=x' } })
    expect(start.status).toBe(302)
    expect(start.headers.get('location')).toBe('https://acct.snowflakecomputing.com/oauth/authorize?x=1')
    const cookies = start.headers.getSetCookie()
    expect(cookies.some((c) => c.startsWith('agents_oauth_bind=bind123'))).toBe(true)
    expect(cookies.some((c) => c.startsWith('tracker='))).toBe(false)
    // Only the bind cookie goes upstream, and the navigation needs no Origin.
    expect(lastSeen('/oauth/start')!.headers.cookie).toBe('agents_oauth_bind=prev')

    const insecure = await fetch(oauth.origin + '/oauth/callback?code=x', { redirect: 'manual' })
    expect(insecure.status, 'http Location').toBe(502)
  })
})

test.describe('T edge session', () => {
  test('T1 /session/service mints only for an allowed Origin, and only in the service modes', async () => {
    await serviceSession(pat)
    expect((await postJson(pat, '/session/service', {}, 'https://evil.example')).status).toBe(403)
    expect((await postJson(pat, '/session/service', {}, null)).status).toBe(403)
    expect((await postJson(pat, '/session/service', {}, 'null')).status).toBe(403)
    expect((await postJson(oauth, '/session/service', {})).status).toBe(409)
    const big = await fetch(pat.origin + '/session/service', { method: 'POST', headers: { Origin: ALLOWED }, body: 'x'.repeat(4097) })
    expect(big.status).toBe(413)
  })

  test('T2 with the session required, a sessionless /api call is 401 and never reaches SPCS', async () => {
    const before = up.seen.length
    for (const [method, path] of [['GET', '/api/agents'], ['POST', '/api/agent/run'], ['GET', '/api/threads']]) {
      const res = await fetch(strict.origin + path, {
        method,
        headers: { Origin: ALLOWED, 'content-type': 'application/json', 'x-agents-session': STUB_SHARED_SECRET, 'x-user-access-token': 'sid' },
        ...(method === 'POST' ? { body: '{}' } : {}),
      })
      expect(res.status, path).toBe(401)
    }
    expect(up.seen.length).toBe(before)
    // The config read stays sessionless: the plugin reads the admin ceiling before it has a session.
    expect((await fetch(strict.origin + '/api/config', { headers: { Origin: ALLOWED } })).status).toBe(200)
  })

  test('T2b with SIGMA_EDGE_SESSION unset the session is required: sessionless /api is 401', async () => {
    const before = up.seen.length
    const res = await fetch(dflt.origin + '/api/agents', { headers: { Origin: ALLOWED, 'x-agents-session': STUB_SHARED_SECRET } })
    expect(res.status).toBe(401)
    expect(up.seen.length).toBe(before)
    expect((await fetch(dflt.origin + '/api/config', { headers: { Origin: ALLOWED } })).status).toBe(200)
    const session = await serviceSession(dflt)
    expect((await fetch(dflt.origin + '/api/agents', { headers: { Origin: ALLOWED, 'x-edge-session': session } })).status).toBe(200)
  })

  test('T2c a service session used with no Origin is refused and never reaches SPCS', async () => {
    const session = await serviceSession(strict)
    const before = up.seen.length
    const noOrigin = await fetch(strict.origin + '/api/agents', { headers: { 'x-edge-session': session } })
    expect(noOrigin.status, 'no Origin, not same-origin').toBe(403)
    // A same-origin read passes the origin policy, but the session was minted for ALLOWED, not this edge.
    const sameOrigin = await fetch(strict.origin + '/api/agents', { headers: { 'x-edge-session': session, 'Sec-Fetch-Site': 'same-origin' } })
    expect(sameOrigin.status, 'same-origin read with a foreign-bound session').toBe(401)
    expect(up.seen.length).toBe(before)
  })

  test('T3 a forged, cross-edge or cross-origin session is 401 and never reaches SPCS', async () => {
    const before = up.seen.length
    const get = (edge: Edge, session: string, origin = ALLOWED) =>
      fetch(edge.origin + '/api/agents', { headers: { Origin: origin, 'x-edge-session': session } })
    const good = await serviceSession(strict)
    expect((await get(strict, 'forged')).status).toBe(401)
    expect((await get(strict, good.slice(0, -4) + 'AAAA')).status, 'tampered tag').toBe(401)
    expect((await get(pat, 'forged')).status, 'optional mode still rejects a bad session').toBe(401)
    // A session minted for one origin cannot be replayed from another allowed origin.
    expect((await get(strict, good, strict.origin)).status).toBe(401)
    // An oauth-edge session is a different claim set; the service edge refuses it.
    const oauthRes = await postJson(oauth, '/session/oauth', { sid: DONE_SID })
    const { session: oauthSession } = (await oauthRes.json()) as { session: string }
    expect((await get(strict, oauthSession)).status).toBe(401)
    expect(up.seen.length).toBe(before + 1) // only the broker poll behind /session/oauth
  })

  test('T4 a valid service session reaches SPCS with the edge secret; client credentials are replaced', async () => {
    const session = await serviceSession(strict)
    const res = await fetch(strict.origin + '/api/agents', {
      headers: { Origin: ALLOWED, 'x-edge-session': session, 'x-agents-session': 'client-secret', 'x-user-access-token': 'client-sid' },
    })
    expect(res.status).toBe(200)
    const s = lastSeen('/api/agents')!
    expect(s.headers['x-agents-session']).toBe(STUB_SHARED_SECRET)
    expect(s.headers['x-user-access-token']).toBeUndefined()
    expect(s.headers['x-edge-session']).toBeUndefined()
    expect(s.headers.authorization).toBe(`Snowflake Token="${STUB_PAT}"`)
  })

  test('T5 /session/oauth mints once the broker reports done; only the edge forwards the sid', async () => {
    const pending = await postJson(oauth, '/session/oauth', { sid: PENDING_SID })
    expect(pending.status).toBe(409)
    const unknown = await postJson(oauth, '/session/oauth', { sid: 'never-issued' })
    expect(unknown.status, 'unknown sid is 410, never 404').toBe(410)
    expect((await postJson(oauth, '/session/oauth', {})).status).toBe(400)
    expect((await postJson(pat, '/session/oauth', { sid: DONE_SID })).status).toBe(409)
    expect((await postJson(oauth, '/session/oauth', { sid: DONE_SID }, 'https://evil.example')).status).toBe(403)

    const done = await postJson(oauth, '/session/oauth', { sid: DONE_SID })
    expect(done.status).toBe(200)
    const { session, expiresIn } = (await done.json()) as { session: string; expiresIn: number }
    expect(expiresIn).toBeLessThanOrEqual(600)
    expect(JSON.stringify(session)).not.toContain(DONE_SID)
    expect(lastSeen('/oauth/poll')!.headers.authorization).toBe(`Snowflake Token="${STUB_PAT}"`)

    await fetch(oauth.origin + '/api/agents', { headers: { Origin: ALLOWED, 'x-edge-session': session, 'x-user-access-token': 'client-sid' } })
    expect(lastSeen('/api/agents')!.headers['x-user-access-token']).toBe(DONE_SID)
  })

  test('T6 a chunked body over 1MB is 413 before reaching SPCS', async () => {
    const runs = () => up.seen.filter((s) => s.path.startsWith('/api/agent/run')).length
    const before = runs()
    const session = await serviceSession(strict)
    const chunk = new TextEncoder().encode('x'.repeat(64 * 1024))
    let sent = 0
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent >= 1_200_000) return c.close()
        sent += chunk.length
        c.enqueue(chunk)
      },
    })
    let status: number | undefined
    try {
      const res = await fetch(strict.origin + '/api/agent/run', {
        method: 'POST',
        headers: { Origin: ALLOWED, 'content-type': 'application/json', 'x-edge-session': session },
        body,
        duplex: 'half',
      } as RequestInit)
      status = res.status
    } catch {
      // The edge may close the socket while the client is still sending; that is also a refusal.
    }
    if (status !== undefined) expect(status).toBe(413)
    expect(runs()).toBe(before)
  })
})

test.describe('S static files', () => {
  test('S1 pages and assets are served with their content type; unknown paths fall back to index', async () => {
    const js = await fetch(pat.origin + '/assets/app.js')
    expect(js.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
    expect(await (await fetch(pat.origin + '/some/route')).text()).toContain('edge-local index')
    expect((await fetch(pat.origin + '/', { method: 'POST' })).status).toBe(405)
    const head = await fetch(pat.origin + '/index.html', { method: 'HEAD' })
    expect(head.status).toBe(200)
  })

  test('S2 traversal, encoded separators and symlinks never escape the dist root', async () => {
    for (const path of ['/..%2fsecret.txt', '/%2e%2e/secret.txt', '/assets/..%2f..%2fsecret.txt', '/..%5csecret.txt', '/index.html%00.js', '/escape.txt', '/%252e%252e%252fsecret.txt']) {
      const res = await fetch(pat.origin + path)
      const body = await res.text()
      expect(body, path).not.toContain(OUTSIDE_SECRET)
    }
  })

  test('S3 a prefix that only looks like /api is served as static', async () => {
    const apix = await fetch(pat.origin + '/apix', { headers: { Origin: ALLOWED } })
    expect(await apix.text()).toContain('edge-local index')
  })
})

test.describe('B boot config', () => {
  test('B1 the edge refuses to start without SPCS_PAT or with a non-https public origin', async () => {
    const noPat = await bootFailure({ PUBLIC_ORIGIN: 'http://localhost:1', SPCS_BASE: 'http://127.0.0.1:1' })
    expect(noPat.code).not.toBe(0)
    expect(noPat.output).toContain('Missing required environment: SPCS_PAT')
    const http = await bootFailure({ PUBLIC_ORIGIN: 'http://edge.example.com', SPCS_BASE: 'http://127.0.0.1:1', SPCS_PAT: 'x' })
    expect(http.code).not.toBe(0)
    expect(http.output).toContain('PUBLIC_ORIGIN must be https')
    const hops = await bootFailure({ PUBLIC_ORIGIN: 'https://edge.example.com', SPCS_BASE: 'http://127.0.0.1:1', SPCS_PAT: 'x', TRUSTED_PROXY_HOPS: '11' })
    expect(hops.output).toContain('TRUSTED_PROXY_HOPS')
    const required = await bootFailure({ PUBLIC_ORIGIN: 'https://edge.example.com', SPCS_BASE: 'http://127.0.0.1:1', SPCS_PAT: 'x', SIGMA_EDGE_SESSION: 'required' })
    expect(required.output).toContain('SIGMA_EDGE_SESSION=required needs EDGE_SESSION_SECRET')
  })
})
