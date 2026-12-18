// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultRuntime } from '@snowflake-agents-embed/edge-core/runtime'
import { route } from './proxy'
import { handleJwtSession, handleServiceSession, openSalesforceSession, signSalesforceSession } from './session'
import { AUDIENCE, ISSUER, makeKeys, signJwt, type TestKeys } from './test-keys'

const SECRET = 's'.repeat(48)
const VF = 'https://example--c.vf.force.com'
let keys: TestKeys
let jwtEnv: Record<string, string>
let patEnv: Record<string, string>
let upstream: ReturnType<typeof vi.fn>

beforeAll(async () => {
  keys = await makeKeys()
  const base = { SPCS_BASE: 'https://spcs.example', SPCS_PAT: 'service-pat', ALLOWED_ORIGIN: VF, EDGE_SESSION_SECRET: SECRET }
  jwtEnv = { ...base, SALESFORCE_JWT_PUBLIC_KEY: keys.publicPem, SALESFORCE_JWT_ISSUER: ISSUER, SALESFORCE_JWT_AUDIENCE: AUDIENCE }
  patEnv = { ...base, SALESFORCE_AUTH_MODE: 'pat', SALESFORCE_SHARED_SECRET: 'shared-secret-value' }
})
beforeEach(() => {
  upstream = vi.fn(async () => Response.json({ ok: true }))
  vi.stubGlobal('fetch', upstream)
})
afterEach(() => vi.unstubAllGlobals())

const post = (path: string, body: unknown, origin: string | null = VF) =>
  new Request(`https://edge.example${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
const mint = (env: Record<string, string>, jwt: string) => handleJwtSession(post('/session/jwt', { jwt }), env as never)
const api = (path: string, session: string | null, env: Record<string, string>, init: RequestInit & { origin?: string | null } = {}) => {
  const { origin = VF, ...rest } = init
  const headers = new Headers(rest.headers)
  if (origin) headers.set('Origin', origin)
  if (session) headers.set('X-Edge-Session', session)
  return route(new Request(`https://edge.example${path}`, { ...rest, headers }), env as never, defaultRuntime) as Promise<Response>
}

describe('POST /session/jwt', () => {
  it('verifies the JWT and seals it into an origin-bound session no longer than the token', async () => {
    const jwt = await signJwt(keys)
    const res = await mint(jwtEnv, jwt)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { session: string; expiresIn: number }
    expect(body.expiresIn).toBeLessThanOrEqual(870)
    expect(body.session).not.toContain(jwt)
    expect(await openSalesforceSession(body.session, SECRET)).toEqual({ m: 'jwt', jwt, origin: VF })
  })
  it('refuses a null, missing or unlisted Origin', async () => {
    const jwt = await signJwt(keys)
    for (const origin of ['null', null, 'https://evil.example']) {
      const res = await handleJwtSession(post('/session/jwt', { jwt }, origin), jwtEnv as never)
      expect(res.status).toBe(403)
    }
  })
  it('401s a forged, wrong-issuer or expiring JWT and 400s a malformed body', async () => {
    expect((await mint(jwtEnv, await signJwt(keys, { iss: 'https://evil.example' }))).status).toBe(401)
    expect((await mint(jwtEnv, await signJwt(keys, { expInS: 40 }))).status).toBe(401)
    expect((await mint(jwtEnv, 'a.b.c')).status).toBe(401)
    expect((await handleJwtSession(post('/session/jwt', 'nope'), jwtEnv as never)).status).toBe(400)
    expect((await handleJwtSession(post('/session/jwt', { jwt: 'x' }), jwtEnv as never)).status).toBe(400)
  })
  it('413s an oversized body and 500s without config or secret', async () => {
    const big = await handleJwtSession(post('/session/jwt', { jwt: 'a'.repeat(9000) }), jwtEnv as never)
    expect(big.status).toBe(413)
    const jwt = await signJwt(keys)
    expect((await mint({ ...jwtEnv, EDGE_SESSION_SECRET: '' }, jwt)).status).toBe(500)
    expect((await mint({ ...jwtEnv, SPCS_PAT: '' }, jwt)).status).toBe(500)
    expect((await mint({ ...jwtEnv, SALESFORCE_JWT_PUBLIC_KEY: '' }, jwt)).status).toBe(500)
  })
  it('is unavailable in a service mode', async () => {
    expect((await mint(patEnv, await signJwt(keys))).status).toBe(409)
  })
})

describe('POST /session/service', () => {
  it('mints an hour-long origin-bound session in a service mode only', async () => {
    const res = await handleServiceSession(post('/session/service', {}), patEnv as never)
    const body = (await res.json()) as { session: string; expiresIn: number }
    expect(body.expiresIn).toBe(3600)
    expect(await openSalesforceSession(body.session, SECRET)).toEqual({ m: 'svc', origin: VF })
    expect((await handleServiceSession(post('/session/service', {}), jwtEnv as never)).status).toBe(409)
    expect((await handleServiceSession(post('/session/service', {}, 'https://evil.example'), patEnv as never)).status).toBe(403)
  })
})

describe('/api proxy', () => {
  it('attaches the PAT and forwards the sealed JWT as X-User-Access-Token, dropping client credential headers', async () => {
    const jwt = await signJwt(keys)
    const { session } = (await (await mint(jwtEnv, jwt)).json()) as { session: string }
    const res = await api('/api/agents', session, jwtEnv, {
      headers: { 'X-User-Access-Token': 'client-forged', 'X-Agents-Session': 'client-forged', 'X-Bot-Auth': 'x' },
    })
    expect(res.status).toBe(200)
    const req = upstream.mock.calls[0][0] as Request
    expect(req.url).toBe('https://spcs.example/api/agents')
    expect(req.headers.get('Authorization')).toBe('Snowflake Token="service-pat"')
    expect(req.headers.get('X-User-Access-Token')).toBe(jwt)
    expect(req.headers.get('X-Agents-Session')).toBeNull()
    expect(req.headers.get('X-Bot-Auth')).toBeNull()
    expect(req.headers.get('X-Edge-Session')).toBeNull()
  })
  it('refuses every call but GET /api/config without a session, before touching SPCS', async () => {
    expect((await api('/api/agents', null, jwtEnv)).status).toBe(401)
    expect((await api('/api/config', null, jwtEnv, { method: 'POST', body: '{}' })).status).toBe(401)
    expect((await api('/api/agents', 'garbage', jwtEnv)).status).toBe(401)
    expect(upstream).not.toHaveBeenCalled()
    expect((await api('/api/config', null, jwtEnv)).status).toBe(200)
    expect(upstream).toHaveBeenCalledTimes(1)
  })
  it('requires an allowed non-null Origin even with a valid session', async () => {
    const { session } = (await (await mint(jwtEnv, await signJwt(keys))).json()) as { session: string }
    expect((await api('/api/agents', session, jwtEnv, { origin: null })).status).toBe(403)
    expect((await api('/api/agents', session, jwtEnv, { origin: 'null' })).status).toBe(403)
    expect(upstream).not.toHaveBeenCalled()
  })
  it('refuses a session replayed from another allowed origin', async () => {
    const env = { ...jwtEnv, ALLOWED_ORIGIN: `${VF},https://other--c.vf.force.com` }
    const { session } = (await (await mint(env, await signJwt(keys))).json()) as { session: string }
    expect((await api('/api/agents', session, env, { origin: 'https://other--c.vf.force.com' })).status).toBe(401)
  })
  it('rejects a session of the wrong mode and a session signed with another secret', async () => {
    const svc = await signSalesforceSession({ m: 'svc', origin: VF }, SECRET)
    expect((await api('/api/agents', svc, jwtEnv)).status).toBe(401)
    const jwtSession = await signSalesforceSession({ m: 'jwt', jwt: await signJwt(keys), origin: VF }, SECRET)
    expect((await api('/api/agents', jwtSession, patEnv)).status).toBe(401)
    const other = await signSalesforceSession({ m: 'svc', origin: VF }, 'z'.repeat(48))
    expect((await api('/api/agents', other, patEnv)).status).toBe(401)
  })
  it('in service mode supplies X-Agents-Session itself, never from the client', async () => {
    const { session } = (await (await handleServiceSession(post('/session/service', {}), patEnv as never)).json()) as { session: string }
    await api('/api/agents', session, patEnv, { headers: { 'X-Agents-Session': 'forged' } })
    const req = upstream.mock.calls[0][0] as Request
    expect(req.headers.get('X-Agents-Session')).toBe('shared-secret-value')
    expect(req.headers.get('X-User-Access-Token')).toBeNull()
  })
  it('caps the API body', async () => {
    const { session } = (await (await handleServiceSession(post('/session/service', {}), patEnv as never)).json()) as { session: string }
    upstream.mockImplementation(async (req: Request) => {
      await req.arrayBuffer().catch(() => undefined)
      return Response.json({ ok: true })
    })
    const res = await api('/api/threads', session, patEnv, { method: 'POST', body: 'x'.repeat(1_000_001), headers: { 'Content-Type': 'text/plain' } })
    expect(res.status).toBe(413)
  })
  it('404s the SPCS token route and unknown paths fall through', async () => {
    expect((await api('/api/token', null, jwtEnv)).status).toBe(404)
    expect(route(new Request('https://edge.example/other'), jwtEnv as never, defaultRuntime)).toBeNull()
  })
})

describe('CORS', () => {
  const opts = (path: string, origin: string | null, extra: Record<string, string> = {}) =>
    route(new Request(`https://edge.example${path}`, { method: 'OPTIONS', headers: { ...(origin ? { Origin: origin } : {}), ...extra } }), jwtEnv as never, defaultRuntime) as Promise<Response>

  it('answers a preflight for the allowed Visualforce origin on /api and /session', async () => {
    for (const p of ['/api/agents', '/session/jwt']) {
      const res = await opts(p, VF, { 'Access-Control-Request-Method': 'POST' })
      expect(res.status).toBe(204)
      expect(res.headers.get('Access-Control-Allow-Origin')).toBe(VF)
      expect(res.headers.get('Access-Control-Allow-Headers')).toContain('X-Edge-Session')
      expect(res.headers.get('Vary')).toBe('Origin')
    }
  })
  it('refuses a preflight from any other or null origin, and ignores other paths', async () => {
    expect((await opts('/api/agents', 'https://evil.example')).status).toBe(403)
    expect((await opts('/session/jwt', 'null')).status).toBe(403)
    expect((await opts('/session/jwt', null)).status).toBe(403)
    expect(route(new Request('https://edge.example/x', { method: 'OPTIONS' }), jwtEnv as never, defaultRuntime)).toBeNull()
  })
  it('adds ACAO to real responses for an allowed origin and never for others', async () => {
    const ok = await api('/api/config', null, jwtEnv)
    expect(ok.headers.get('Access-Control-Allow-Origin')).toBe(VF)
    const denied = await api('/api/config', null, jwtEnv, { origin: 'https://evil.example' })
    expect(denied.status).toBe(403)
    expect(denied.headers.get('Access-Control-Allow-Origin')).toBeNull()
  })
  it('allows localhost only behind the dev flag', async () => {
    const res = await route(new Request('https://edge.example/api/config', { headers: { Origin: 'http://localhost:5173' } }), { ...jwtEnv, SALESFORCE_ALLOW_LOCALHOST_ORIGIN: '1' } as never, defaultRuntime)
    expect(res!.status).toBe(200)
    const off = await route(new Request('https://edge.example/api/config', { headers: { Origin: 'http://localhost:5173' } }), jwtEnv as never, defaultRuntime)
    expect(off!.status).toBe(403)
  })
})
