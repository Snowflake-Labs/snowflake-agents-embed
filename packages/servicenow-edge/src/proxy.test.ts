// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultRuntime } from '@snowflake-agents-embed/edge-core/runtime'
import { resetReplayCache } from './jwt'
import { route } from './proxy'
import { openServiceNowSession, signServiceNowSession } from './session'
import { baseEnv, browser, mintRequest, PARENT, SECRET, type BrowserInit } from './test-helpers'
import { AUDIENCE, ISSUER, makeKeys, signJwt, type TestKeys } from './test-keys'

const SHARED = 'shared-secret-value'.padEnd(40, 'x')
const patEnv = { ...baseEnv, SERVICENOW_AUTH_MODE: 'pat', SERVICENOW_SHARED_SECRET: SHARED }
const oauthEnv = { ...baseEnv, SERVICENOW_AUTH_MODE: 'snowflake-oauth' }
let jwtEnv: Record<string, string>
let keys: TestKeys
let upstream: ReturnType<typeof vi.fn>

beforeAll(async () => {
  keys = await makeKeys()
  jwtEnv = { ...baseEnv, SERVICENOW_JWT_PUBLIC_KEY: keys.publicPem, SERVICENOW_JWT_ISSUER: ISSUER, SERVICENOW_JWT_AUDIENCE: AUDIENCE }
})
beforeEach(() => {
  resetReplayCache()
  upstream = vi.fn(async () => Response.json({ ok: true }))
  vi.stubGlobal('fetch', upstream)
})
afterEach(() => vi.unstubAllGlobals())

const call = (req: Request, env: Record<string, string>) => route(req, env as never, defaultRuntime) as Promise<Response>
const api = (path: string, session: string | null, env: Record<string, string>, init: BrowserInit = {}) => {
  const headers = new Headers(init.headers)
  if (session) headers.set('X-Edge-Session', session)
  return call(browser(path, { ...init, headers }), env)
}
const sent = (i = 0) => upstream.mock.calls[i][0] as Request

describe('POST /session/jwt', () => {
  it('verifies the ServiceNow JWT and seals it with the parent origin', async () => {
    const token = await signJwt(keys)
    const res = await call(mintRequest('/session/jwt', { token, parentOrigin: PARENT }), jwtEnv)
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    const { session, expiresIn } = (await res.json()) as { session: string; expiresIn: number }
    expect(expiresIn).toBeLessThanOrEqual(300)
    expect(await openServiceNowSession(session, SECRET)).toEqual({ m: 'jwt', tok: token, po: PARENT })
  })
  it('401s an invalid, expiring or replayed token and 500s missing verification config', async () => {
    const replay = await signJwt(keys, { jti: 'once' })
    expect((await call(mintRequest('/session/jwt', { token: replay, parentOrigin: PARENT }), jwtEnv)).status).toBe(200)
    for (const token of ['nope', await signJwt(keys, { expInS: 20 }), replay]) {
      expect((await call(mintRequest('/session/jwt', { token, parentOrigin: PARENT }), jwtEnv)).status).toBe(401)
    }
    const res = await call(mintRequest('/session/jwt', { token: await signJwt(keys), parentOrigin: PARENT }), baseEnv)
    expect(res.status).toBe(500)
  })
  it('403s cross-site callers, missing Sec-Fetch-Site and unlisted instances', async () => {
    const token = await signJwt(keys)
    const cases: [unknown, BrowserInit][] = [
      [{ token, parentOrigin: PARENT }, { origin: PARENT, site: 'cross-site' }],
      [{ token, parentOrigin: PARENT }, { site: null }],
      [{ token, parentOrigin: 'https://evil.service-now.com' }, {}],
      [{ token, parentOrigin: 'null' }, {}],
    ]
    for (const [body, init] of cases) expect((await call(mintRequest('/session/jwt', body, init), jwtEnv)).status).toBe(403)
  })
  it('400s malformed bodies, 413s oversized ones, 409s in another mode, 405s a GET', async () => {
    for (const body of ['{bad', '[]', 'null']) expect((await call(mintRequest('/session/jwt', body), jwtEnv)).status).toBe(400)
    expect((await call(mintRequest('/session/jwt', { pad: 'x'.repeat(9000) }), jwtEnv)).status).toBe(413)
    expect((await call(mintRequest('/session/jwt', { token: 'a.b.c', parentOrigin: PARENT }), patEnv)).status).toBe(409)
    expect((await call(browser('/session/jwt'), jwtEnv)).status).toBe(405)
  })
  it('500s without the edge session secret or SPCS config', async () => {
    const body = { token: await signJwt(keys), parentOrigin: PARENT }
    expect((await call(mintRequest('/session/jwt', body), { ...jwtEnv, EDGE_SESSION_SECRET: '' })).status).toBe(500)
    expect((await call(mintRequest('/session/jwt', body), { ...jwtEnv, SPCS_BASE: '' })).status).toBe(500)
  })
})

describe('POST /session/oauth', () => {
  it('mints once the broker reports done, bound to the parent', async () => {
    upstream.mockResolvedValueOnce(Response.json({ done: true, expiresIn: 600 }))
    const res = await call(mintRequest('/session/oauth', { sid: 'sid-1', parentOrigin: PARENT }), oauthEnv)
    expect(res.status).toBe(200)
    expect(new URL(sent().url).pathname).toBe('/oauth/poll')
    const { session, expiresIn } = (await res.json()) as { session: string; expiresIn: number }
    expect(expiresIn).toBeLessThanOrEqual(600)
    expect(await openServiceNowSession(session, SECRET)).toEqual({ m: 'oauth', sid: 'sid-1', po: PARENT })
  })
  it('maps broker answers: pending 409, unknown 410, failure 502', async () => {
    const mint = () => call(mintRequest('/session/oauth', { sid: 'sid-1', parentOrigin: PARENT }), oauthEnv)
    upstream.mockResolvedValueOnce(Response.json({ done: false }))
    expect((await mint()).status).toBe(409)
    upstream.mockResolvedValueOnce(Response.json({ error: 'x' }, { status: 404 }))
    expect((await mint()).status).toBe(410)
    upstream.mockResolvedValueOnce(new Response('x', { status: 503 }))
    expect((await mint()).status).toBe(502)
    upstream.mockResolvedValueOnce(new Response('not json'))
    expect((await mint()).status).toBe(502)
  })
  it('400s a missing sid and 409s in another mode', async () => {
    expect((await call(mintRequest('/session/oauth', { parentOrigin: PARENT }), oauthEnv)).status).toBe(400)
    expect((await call(mintRequest('/session/oauth', { sid: 's', parentOrigin: PARENT }), jwtEnv)).status).toBe(409)
  })
  it('passes the popup completion code through to the broker poll and 400s a malformed one', async () => {
    const code = 'k'.repeat(43)
    upstream.mockResolvedValueOnce(Response.json({ done: true, expiresIn: 600 }))
    expect((await call(mintRequest('/session/oauth', { sid: 'sid-1', code, parentOrigin: PARENT }), oauthEnv)).status).toBe(200)
    expect(await sent().json()).toEqual({ sid: 'sid-1', code })
    expect((await call(mintRequest('/session/oauth', { sid: 'sid-1', code: 'short', parentOrigin: PARENT }), oauthEnv)).status).toBe(400)
  })
})

describe('POST /session/service', () => {
  it('mints an hour-long origin-bound session in service modes only', async () => {
    const res = await call(mintRequest('/session/service', { parentOrigin: PARENT }), patEnv)
    expect(res.status).toBe(200)
    const { session, expiresIn } = (await res.json()) as { session: string; expiresIn: number }
    expect(expiresIn).toBe(3600)
    expect(await openServiceNowSession(session, SECRET)).toEqual({ m: 'svc', po: PARENT })
    expect((await call(mintRequest('/session/service', { parentOrigin: PARENT }), jwtEnv)).status).toBe(409)
  })
})

describe('GET /session/info', () => {
  it('reports the mode and per-user history', async () => {
    expect(await (await call(browser('/session/info'), jwtEnv)).json()).toEqual({ mode: 'external-oauth', perUserHistory: true })
    expect(await (await call(browser('/session/info'), patEnv)).json()).toEqual({ mode: 'pat', perUserHistory: false })
    expect((await call(browser('/session/info'), { ...baseEnv, SERVICENOW_AUTH_MODE: 'bogus' })).status).toBe(500)
    expect((await call(browser('/session/info', { method: 'POST' }), jwtEnv)).status).toBe(405)
  })
})

describe('/api proxy', () => {
  it('lets /api/config through without a session', async () => {
    expect((await api('/api/config', null, jwtEnv)).status).toBe(200)
    expect(sent().headers.get('X-User-Access-Token')).toBeNull()
  })
  it('401s other calls without a valid session', async () => {
    expect((await api('/api/agents', null, jwtEnv)).status).toBe(401)
    expect((await api('/api/agents', 'garbage', jwtEnv)).status).toBe(401)
    expect(upstream).not.toHaveBeenCalled()
  })
  it('forwards the sealed JWT only from a JWT session in external-oauth', async () => {
    const s = await signServiceNowSession({ m: 'jwt', tok: 'h.p.s', po: PARENT }, SECRET)
    expect((await api('/api/agents', s, jwtEnv, { headers: { 'X-User-Access-Token': 'forged', 'X-Agents-Session': 'forged' } })).status).toBe(200)
    expect(sent().headers.get('X-User-Access-Token')).toBe('h.p.s')
    expect(sent().headers.get('X-Agents-Session')).toBeNull()
    expect((await api('/api/agents', s, patEnv)).status).toBe(401)
  })
  it('forwards the broker sid from an OAuth session in snowflake-oauth', async () => {
    const s = await signServiceNowSession({ m: 'oauth', sid: 'sid-9', po: PARENT }, SECRET)
    expect((await api('/api/agents', s, oauthEnv)).status).toBe(200)
    expect(sent().headers.get('X-User-Access-Token')).toBe('sid-9')
    expect((await api('/api/agents', s, jwtEnv)).status).toBe(401)
  })
  it('adds the shared secret for a service session in service modes only', async () => {
    const s = await signServiceNowSession({ m: 'svc', po: PARENT }, SECRET)
    expect((await api('/api/agents', s, patEnv)).status).toBe(200)
    expect(sent().headers.get('X-Agents-Session')).toBe(SHARED)
    expect((await api('/api/agents', s, jwtEnv)).status).toBe(401)
  })
  it('ends sessions whose instance was removed from ALLOWED_ORIGIN', async () => {
    const s = await signServiceNowSession({ m: 'svc', po: PARENT }, SECRET)
    expect((await api('/api/agents', s, { ...patEnv, ALLOWED_ORIGIN: 'https://dev2.service-now.com' })).status).toBe(401)
  })
  it('refuses cross-origin /api calls', async () => {
    const s = await signServiceNowSession({ m: 'svc', po: PARENT }, SECRET)
    expect((await api('/api/agents', s, patEnv, { origin: PARENT, site: 'cross-site' })).status).toBe(403)
  })
})

describe('/oauth passthrough', () => {
  it('proxies the broker in snowflake-oauth, including the popup navigations', async () => {
    expect((await call(mintRequest('/oauth/init', { handle: 'h' }), oauthEnv)).status).toBe(200)
    expect(new URL(sent().url).pathname).toBe('/oauth/init')
    const nav = new Request('https://edge.example/oauth/start?ticket=t', { method: 'GET' })
    expect((await call(nav, oauthEnv)).status).not.toBe(403)
  })
  it('is absent in every other mode', async () => {
    expect((await call(mintRequest('/oauth/init', { handle: 'h' }), jwtEnv)).status).toBe(404)
    expect(upstream).not.toHaveBeenCalled()
  })
})
