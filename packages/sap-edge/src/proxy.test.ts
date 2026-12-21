// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { decodeJwt } from 'jose'
import { defaultRuntime } from '@snowflake-agents-embed/edge-core/runtime'
import { resetReplayCache } from './abap-jwt'
import { resetIssuerForTest } from './issuer'
import { route } from './proxy'
import { openSapSession, signSapSession } from './session'
import { baseEnv, browser, mintRequest, PARENT, SECRET, type BrowserInit } from './test-helpers'
import { AUDIENCE, issuersJson, makeIssuerPem, makeKeys, signAbapJwt, type TestKeys } from './test-keys'

const SHARED = 'shared-secret-value'.padEnd(40, 'x')
const patEnv = { ...baseEnv, SAP_AUTH_MODE: 'pat', SAP_SHARED_SECRET: SHARED }
let jwtEnv: Record<string, string>
let keys: TestKeys
let upstream: ReturnType<typeof vi.fn>

beforeAll(async () => {
  keys = await makeKeys()
  jwtEnv = {
    ...baseEnv,
    SAP_JWT_ISSUERS: issuersJson(keys.publicPem),
    SAP_JWT_AUDIENCE: AUDIENCE,
    SAP_USER_MAP: JSON.stringify({ 'S4H/100/ALICE': 'ALICE_SF' }),
    SAP_OAUTH_ISSUER: 'https://edge.example',
    SAP_OAUTH_AUDIENCE: 'https://acct.snowflakecomputing.com',
    SAP_OAUTH_ROLE: 'AGENT_ROLE',
    SAP_OAUTH_KEY_ID: 'edge-1',
    SAP_OAUTH_PRIVATE_KEY: await makeIssuerPem(),
  }
})
beforeEach(() => {
  resetReplayCache()
  resetIssuerForTest()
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
  it('verifies the ABAP JWT, maps the user and seals the edge-issued token with the parent origin', async () => {
    const token = await signAbapJwt(keys)
    const res = await call(mintRequest('/session/jwt', { token, parentOrigin: PARENT }), jwtEnv)
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    const { session, expiresIn } = (await res.json()) as { session: string; expiresIn: number }
    expect(expiresIn).toBeLessThanOrEqual(600)
    const opened = await openSapSession(session, SECRET)
    expect(opened).toMatchObject({ m: 'user', po: PARENT, u: 'S4H/100/ALICE' })
    // The ABAP token itself is never forwarded: Snowflake gets the edge's token for the mapped login.
    const issued = decodeJwt((opened as { tok: string }).tok)
    expect(issued).toMatchObject({ sub: 'ALICE_SF', iss: 'https://edge.example', scp: 'session:role:AGENT_ROLE' })
    expect((opened as { tok: string }).tok).not.toBe(token)
  })
  it('403s a user with no mapping, unless the email fallback is on', async () => {
    const token = () => signAbapJwt(keys, { sub: 'BOB' })
    const res = await call(mintRequest('/session/jwt', { token: await token(), parentOrigin: PARENT }), jwtEnv)
    expect(res.status).toBe(403)
    const ok = await call(mintRequest('/session/jwt', { token: await token(), parentOrigin: PARENT }), { ...jwtEnv, SAP_MAP_EMAIL: '1' })
    expect(ok.status).toBe(200)
    const { session } = (await ok.json()) as { session: string }
    expect(decodeJwt(((await openSapSession(session, SECRET)) as { tok: string }).tok).sub).toBe('ada@example.com')
  })
  it('401s an invalid, expiring or replayed token and 500s missing verification config', async () => {
    const replay = await signAbapJwt(keys, { jti: 'once' })
    expect((await call(mintRequest('/session/jwt', { token: replay, parentOrigin: PARENT }), jwtEnv)).status).toBe(200)
    for (const token of ['nope', await signAbapJwt(keys, { expInS: 10 }), replay]) {
      expect((await call(mintRequest('/session/jwt', { token, parentOrigin: PARENT }), jwtEnv)).status).toBe(401)
    }
    const res = await call(mintRequest('/session/jwt', { token: await signAbapJwt(keys), parentOrigin: PARENT }), { ...baseEnv, SAP_AUTH_MODE: 'external-oauth' })
    expect(res.status).toBe(500)
  })
  it('500s when the edge issuer or the user map is misconfigured', async () => {
    const body = () => signAbapJwt(keys).then((token) => ({ token, parentOrigin: PARENT }))
    expect((await call(mintRequest('/session/jwt', await body()), { ...jwtEnv, SAP_OAUTH_KEY_ID: '' })).status).toBe(500)
    expect((await call(mintRequest('/session/jwt', await body()), { ...jwtEnv, SAP_USER_MAP: 'nope' })).status).toBe(500)
  })
  it('403s cross-site callers, missing Sec-Fetch-Site and unlisted origins', async () => {
    const token = await signAbapJwt(keys)
    const cases: [unknown, BrowserInit][] = [
      [{ token, parentOrigin: PARENT }, { origin: PARENT, site: 'cross-site' }],
      [{ token, parentOrigin: PARENT }, { site: null }],
      [{ token, parentOrigin: 'https://evil.sap.com' }, {}],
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
    const body = { token: await signAbapJwt(keys), parentOrigin: PARENT }
    expect((await call(mintRequest('/session/jwt', body), { ...jwtEnv, EDGE_SESSION_SECRET: '' })).status).toBe(500)
    expect((await call(mintRequest('/session/jwt', body), { ...jwtEnv, SPCS_BASE: '' })).status).toBe(500)
  })
})

describe('POST /session/service', () => {
  it('mints an hour-long origin-bound session in service modes only', async () => {
    const res = await call(mintRequest('/session/service', { parentOrigin: PARENT }), patEnv)
    expect(res.status).toBe(200)
    const { session, expiresIn } = (await res.json()) as { session: string; expiresIn: number }
    expect(expiresIn).toBe(3600)
    expect(await openSapSession(session, SECRET)).toEqual({ m: 'svc', po: PARENT })
    expect((await call(mintRequest('/session/service', { parentOrigin: PARENT }), jwtEnv)).status).toBe(409)
  })
})

describe('GET /session/info', () => {
  it('reports the mode and per-user history', async () => {
    expect(await (await call(browser('/session/info'), jwtEnv)).json()).toEqual({ mode: 'external-oauth', perUserHistory: true })
    expect(await (await call(browser('/session/info'), patEnv)).json()).toEqual({ mode: 'pat', perUserHistory: false })
    expect((await call(browser('/session/info'), { ...baseEnv, SAP_AUTH_MODE: 'bogus' })).status).toBe(500)
    expect((await call(browser('/session/info', { method: 'POST' }), jwtEnv)).status).toBe(405)
  })
  it('no longer offers the Snowflake OAuth popup mode', async () => {
    expect((await call(browser('/session/info'), { ...baseEnv, SAP_AUTH_MODE: 'snowflake-oauth' })).status).toBe(500)
  })
})

describe('GET /.well-known/jwks.json', () => {
  it('publishes the issuer keys in external-oauth only', async () => {
    const res = await call(browser('/.well-known/jwks.json'), jwtEnv)
    expect(res.status).toBe(200)
    const { keys: published } = (await res.json()) as { keys: { kid: string; kty: string; d?: string }[] }
    expect(published).toHaveLength(1)
    expect(published[0]).toMatchObject({ kid: 'edge-1', kty: 'RSA' })
    expect(published[0]!.d).toBeUndefined()
    expect((await call(browser('/.well-known/jwks.json'), patEnv)).status).toBe(404)
    expect((await call(browser('/.well-known/jwks.json', { method: 'POST' }), jwtEnv)).status).toBe(405)
    expect((await call(browser('/.well-known/jwks.json'), { ...jwtEnv, SAP_OAUTH_ROLE: '' })).status).toBe(500)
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
  it('forwards the sealed token only from a user session in external-oauth', async () => {
    const s = await signSapSession({ m: 'user', tok: 'h.p.s', po: PARENT, u: 'S4H/100/ALICE' }, SECRET)
    expect((await api('/api/agents', s, jwtEnv, { headers: { 'X-User-Access-Token': 'forged', 'X-Agents-Session': 'forged' } })).status).toBe(200)
    expect(sent().headers.get('X-User-Access-Token')).toBe('h.p.s')
    expect(sent().headers.get('X-Agents-Session')).toBeNull()
    expect((await api('/api/agents', s, patEnv)).status).toBe(401)
  })
  it('adds the shared secret for a service session in service modes only', async () => {
    const s = await signSapSession({ m: 'svc', po: PARENT }, SECRET)
    expect((await api('/api/agents', s, patEnv)).status).toBe(200)
    expect(sent().headers.get('X-Agents-Session')).toBe(SHARED)
    expect((await api('/api/agents', s, jwtEnv)).status).toBe(401)
  })
  it('ends sessions whose origin was removed from ALLOWED_ORIGIN', async () => {
    const s = await signSapSession({ m: 'svc', po: PARENT }, SECRET)
    expect((await api('/api/agents', s, { ...patEnv, ALLOWED_ORIGIN: 'https://dev2.sap.com' })).status).toBe(401)
  })
  it('refuses cross-origin /api calls', async () => {
    const s = await signSapSession({ m: 'svc', po: PARENT }, SECRET)
    expect((await api('/api/agents', s, patEnv, { origin: PARENT, site: 'cross-site' })).status).toBe(403)
  })
  it('has no /oauth broker', async () => {
    // Unrouted: the host app answers it, and nothing reaches SPCS.
    expect(route(mintRequest('/oauth/init', { handle: 'h' }), jwtEnv as never, defaultRuntime)).toBeNull()
    expect(upstream).not.toHaveBeenCalled()
  })
})
