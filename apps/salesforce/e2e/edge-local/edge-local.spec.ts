/**
 * edge-local (T1, every PR): the real Node edge process in front of a stub SPCS upstream.
 * Covers the origin gate, session minting per auth mode, credential custody and boot refusals.
 */
import { expect, test } from '@playwright/test'
import { makeKeys, signJwt, type TestKeys } from '../../../../packages/salesforce-edge/src/test-keys.js'
import {
  ALLOWED, AUDIENCE, ISSUER, STUB_EDGE_SECRET, STUB_PAT, STUB_SHARED_SECRET,
  bootFailure, startEdge, startUpstream, type Edge, type Upstream,
} from './stack.js'

let up: Upstream
let keys: TestKeys
let oauth: Edge // external-oauth
let service: Edge // pat, shared secret
let local: Edge // external-oauth, localhost origins allowed

test.describe.configure({ mode: 'default' })

test.beforeAll(async () => {
  up = await startUpstream()
  keys = await makeKeys()
  const common = { SPCS_BASE: up.base, SPCS_PAT: STUB_PAT, ALLOWED_ORIGIN: ALLOWED, EDGE_SESSION_SECRET: STUB_EDGE_SECRET }
  const jwtEnv = { SALESFORCE_JWT_PUBLIC_KEY: keys.publicPem, SALESFORCE_JWT_ISSUER: ISSUER, SALESFORCE_JWT_AUDIENCE: AUDIENCE }
  ;[oauth, service, local] = await Promise.all([
    startEdge({ ...common, ...jwtEnv, SALESFORCE_AUTH_MODE: 'external-oauth' }),
    startEdge({ ...common, SALESFORCE_AUTH_MODE: 'pat', SALESFORCE_SHARED_SECRET: STUB_SHARED_SECRET }),
    startEdge({ ...common, ...jwtEnv, SALESFORCE_AUTH_MODE: 'external-oauth', SALESFORCE_ALLOW_LOCALHOST_ORIGIN: '1' }),
  ])
})

test.afterAll(async () => {
  await Promise.all([oauth?.stop(), service?.stop(), local?.stop()])
  await up?.close()
})

const lastSeen = (prefix: string) => [...up.seen].reverse().find((s) => s.path.startsWith(prefix))

const post = (edge: Edge, path: string, body: unknown, origin: string | null = ALLOWED, raw = false) =>
  fetch(edge.origin + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(origin ? { Origin: origin } : {}) },
    body: raw ? (body as string) : JSON.stringify(body),
  })

async function mint(edge: Edge, path: string, body: unknown, origin = ALLOWED): Promise<string> {
  const res = await post(edge, path, body, origin)
  expect(res.status).toBe(200)
  const { session, expiresIn } = (await res.json()) as { session: string; expiresIn: number }
  expect(expiresIn).toBeGreaterThan(0)
  return session
}

const api = (edge: Edge, path: string, session: string | null, origin: string | null = ALLOWED) =>
  fetch(edge.origin + path, {
    headers: { ...(origin ? { Origin: origin } : {}), ...(session ? { 'X-Edge-Session': session } : {}) },
  })

test.describe('S edge security', () => {
  test('S1 /session routes refuse a foreign or null Origin with 403', async () => {
    for (const origin of ['https://evil.example.com', 'null', null]) {
      const jwt = await signJwt(keys)
      const res = await post(oauth, '/session/jwt', { jwt }, origin)
      expect(res.status, String(origin)).toBe(403)
    }
  })

  test('S2 /api/config is sessionless; every other /api path is 401 without a session and never reaches SPCS', async () => {
    const before = up.seen.length
    const cfg = await api(oauth, '/api/config', null)
    expect(cfg.status).toBe(200)
    const after = up.seen.length
    expect(after).toBe(before + 1)
    for (const path of ['/api/agents', '/api/threads']) {
      expect((await api(oauth, path, null)).status).toBe(401)
    }
    expect(up.seen.length).toBe(after)
  })

  test('S3 a valid JWT mints a session and the edge forwards the JWT, not the PAT, as the user token', async () => {
    const jwt = await signJwt(keys)
    const session = await mint(oauth, '/session/jwt', { jwt })
    const res = await api(oauth, '/api/agents', session)
    expect(res.status).toBe(200)
    const seen = lastSeen('/api/agents')!
    expect(seen.headers['x-user-access-token']).toBe(jwt)
    expect(seen.headers['x-edge-session']).toBeUndefined()
  })

  test('S4 a session is bound to its minting origin', async () => {
    const session = await mint(local, '/session/jwt', { jwt: await signJwt(keys) }, 'http://localhost:4181')
    expect((await api(local, '/api/agents', session, 'http://127.0.0.1:4181')).status).toBe(401)
    expect((await api(local, '/api/agents', session, 'http://localhost:4181')).status).toBe(200)
  })

  test('S5 bad JWTs are rejected: wrong issuer, wrong audience, expiring, no sub, non-JWT, bad JSON', async () => {
    const bad = [
      await signJwt(keys, { iss: 'https://other.my.salesforce.com' }),
      await signJwt(keys, { aud: 'https://other.snowflakecomputing.com' }),
      await signJwt(keys, { expInS: 20 }),
      await signJwt(keys, { sub: null }),
    ]
    for (const jwt of bad) expect((await post(oauth, '/session/jwt', { jwt })).status).toBe(401)
    expect((await post(oauth, '/session/jwt', { jwt: 'not-a-jwt' })).status).toBe(400)
    expect((await post(oauth, '/session/jwt', '{nope', ALLOWED, true)).status).toBe(400)
    expect((await post(oauth, '/session/jwt', 'x'.repeat(9000), ALLOWED, true)).status).toBe(413)
  })

  test('S6 a JWT signed by another key is rejected', async () => {
    const other = await makeKeys()
    expect((await post(oauth, '/session/jwt', { jwt: await signJwt(other) })).status).toBe(401)
  })

  test('S7 auth mode gates the session route: 409 on the wrong one', async () => {
    expect((await post(oauth, '/session/service', {})).status).toBe(409)
    expect((await post(service, '/session/jwt', { jwt: await signJwt(keys) })).status).toBe(409)
  })

  test('S8 service mode attaches the shared secret and PAT custody stays at the edge', async () => {
    const session = await mint(service, '/session/service', {})
    const res = await fetch(service.origin + '/api/agents', {
      headers: { Origin: ALLOWED, 'X-Edge-Session': session, 'X-Agents-Session': 'client-forged', Authorization: 'Bearer client-forged' },
    })
    expect(res.status).toBe(200)
    const seen = lastSeen('/api/agents')!
    expect(seen.headers['x-agents-session']).toBe(STUB_SHARED_SECRET)
    expect(seen.headers['authorization']).toBe(`Snowflake Token="${STUB_PAT}"`)
    expect(res.headers.get('set-cookie')).toBeNull()
    expect(service.output()).not.toContain(STUB_PAT)
  })

  test('S9 the localhost origin is allowed only when opted in', async () => {
    const jwt = await signJwt(keys)
    expect((await post(oauth, '/session/jwt', { jwt }, 'http://localhost:4181')).status).toBe(403)
    expect((await post(local, '/session/jwt', { jwt }, 'http://localhost:4181')).status).toBe(200)
  })

  test('S10 /api/token is 404 and the edge serves no pages', async () => {
    const session = await mint(oauth, '/session/jwt', { jwt: await signJwt(keys) })
    expect((await api(oauth, '/api/token', session)).status).toBe(404)
    expect((await api(oauth, '/api/%74oken', session)).status).toBe(404)
    expect((await fetch(oauth.origin + '/index.html')).status).toBeGreaterThanOrEqual(400)
  })
})

test.describe('B boot refusals', () => {
  const base = { SPCS_BASE: 'http://127.0.0.1:9', SPCS_PAT: STUB_PAT }

  test('B1 a short EDGE_SESSION_SECRET refuses to start', async () => {
    const r = await bootFailure({ ...base, PUBLIC_ORIGIN: 'http://localhost:1', EDGE_SESSION_SECRET: 'short' })
    expect(r.code).not.toBe(0)
    expect(r.output).toContain('EDGE_SESSION_SECRET')
    expect(r.output).not.toContain(STUB_PAT)
  })

  test('B2 an unknown auth mode refuses to start', async () => {
    const r = await bootFailure({ ...base, PUBLIC_ORIGIN: 'http://localhost:1', EDGE_SESSION_SECRET: STUB_EDGE_SECRET, SALESFORCE_AUTH_MODE: 'bogus' })
    expect(r.code).not.toBe(0)
    expect(r.output).toContain('SALESFORCE_AUTH_MODE')
  })
})
