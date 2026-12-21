/**
 * edge-local (T1, every PR): the real Node edge process in front of a stub SPCS upstream.
 * Covers frame-ancestors, the same-origin and parent-origin gates, session minting per auth mode,
 * credential custody, JWT replay and boot refusals.
 */
import { expect, test } from '@playwright/test'
import { makeKeys, signJwt, type TestKeys } from '../../../../packages/servicenow-edge/src/test-keys.js'
import {
  ALLOWED, AUDIENCE, ISSUER, STUB_EDGE_SECRET, STUB_PAT, STUB_SHARED_SECRET,
  bootFailure, startEdge, startUpstream, stubAssets, type Edge, type Upstream,
} from './stack.js'

const HARNESS_PARENT = 'http://localhost:4191'

let up: Upstream
let keys: TestKeys
let oauth: Edge // external-oauth, instance origin only
let service: Edge // pat, shared secret
let local: Edge // external-oauth, localhost parents allowed

test.describe.configure({ mode: 'default' })

test.beforeAll(async () => {
  up = await startUpstream()
  keys = await makeKeys()
  const common = {
    SPCS_BASE: up.base, SPCS_PAT: STUB_PAT, ALLOWED_ORIGIN: ALLOWED, EDGE_SESSION_SECRET: STUB_EDGE_SECRET,
    SERVICENOW_EDGE_STATIC_DIR: stubAssets(),
  }
  const jwtEnv = { SERVICENOW_JWT_PUBLIC_KEY: keys.publicPem, SERVICENOW_JWT_ISSUER: ISSUER, SERVICENOW_JWT_AUDIENCE: AUDIENCE }
  ;[oauth, service, local] = await Promise.all([
    startEdge({ ...common, ...jwtEnv, SERVICENOW_AUTH_MODE: 'external-oauth' }),
    startEdge({ ...common, SERVICENOW_AUTH_MODE: 'pat', SERVICENOW_SHARED_SECRET: STUB_SHARED_SECRET }),
    startEdge({ ...common, ...jwtEnv, SERVICENOW_AUTH_MODE: 'external-oauth', SERVICENOW_ALLOW_LOCALHOST_ORIGIN: '1' }),
  ])
})

test.afterAll(async () => {
  await Promise.all([oauth?.stop(), service?.stop(), local?.stop()])
  await up?.close()
})

const lastSeen = (prefix: string) => [...up.seen].reverse().find((s) => s.path.startsWith(prefix))

/** A browser call from the edge's own /embed/ page: Origin is the edge, Sec-Fetch-Site same-origin. */
const sameOrigin = (edge: Edge, site = 'same-origin', origin: string | null = edge.origin): Record<string, string> => ({
  ...(origin ? { Origin: origin } : {}),
  ...(site ? { 'Sec-Fetch-Site': site } : {}),
})

const post = (edge: Edge, path: string, body: unknown, headers = sameOrigin(edge), raw = false) =>
  fetch(edge.origin + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: raw ? (body as string) : JSON.stringify(body),
  })

async function mint(edge: Edge, path: string, body: unknown): Promise<string> {
  const res = await post(edge, path, body)
  expect(res.status).toBe(200)
  const { session, expiresIn } = (await res.json()) as { session: string; expiresIn: number }
  expect(expiresIn).toBeGreaterThan(0)
  return session
}

const api = (edge: Edge, path: string, session: string | null, extra: Record<string, string> = {}) =>
  fetch(edge.origin + path, { headers: { ...sameOrigin(edge), ...(session ? { 'X-Edge-Session': session } : {}), ...extra } })

test.describe('E edge', () => {
  test('E1 /embed/ is framable by the instance only; other paths by nothing', async () => {
    const embed = await fetch(oauth.origin + '/embed/')
    expect(embed.status).toBe(200)
    expect(embed.headers.get('content-security-policy')).toContain(`frame-ancestors ${ALLOWED}`)
    const info = await fetch(oauth.origin + '/session/info')
    expect(info.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    const dev = await fetch(local.origin + '/embed/')
    expect(dev.headers.get('content-security-policy')).toContain('http://localhost:*')
  })

  test('E2 /session/info names the mint route per mode', async () => {
    expect(await (await fetch(oauth.origin + '/session/info')).json()).toEqual({ mode: 'external-oauth', perUserHistory: true })
    expect(await (await fetch(service.origin + '/session/info')).json()).toEqual({ mode: 'pat', perUserHistory: false })
  })

  test('E3 pat: /session/service mints for an allowed instance; the edge attaches the shared secret and PAT, dropping client copies', async () => {
    const session = await mint(service, '/session/service', { parentOrigin: ALLOWED })
    const res = await api(service, '/api/agents', session, { 'X-Agents-Session': 'client-forged', 'X-User-Access-Token': 'forged', Authorization: 'Bearer forged' })
    expect(res.status).toBe(200)
    const seen = lastSeen('/api/agents')!
    expect(seen.headers['x-agents-session']).toBe(STUB_SHARED_SECRET)
    expect(seen.headers['authorization']).toBe(`Snowflake Token="${STUB_PAT}"`)
    expect(seen.headers['x-user-access-token']).toBeUndefined()
    expect(res.headers.get('set-cookie')).toBeNull()
    expect(service.output()).not.toContain(STUB_PAT)
  })

  test('E4 mints refuse an unlisted parent, a cross-site caller and a missing Sec-Fetch-Site with 403', async () => {
    expect((await post(service, '/session/service', { parentOrigin: 'https://evil.service-now.com' })).status).toBe(403)
    expect((await post(service, '/session/service', { parentOrigin: ALLOWED }, sameOrigin(service, 'cross-site', ALLOWED))).status).toBe(403)
    expect((await post(service, '/session/service', { parentOrigin: ALLOWED }, sameOrigin(service, ''))).status).toBe(403)
    expect((await post(service, '/session/service', { parentOrigin: HARNESS_PARENT })).status).toBe(403)
  })

  test('E5 /api/config is sessionless; other /api paths are 401 without a session and never reach SPCS', async () => {
    expect((await api(oauth, '/api/config', null)).status).toBe(200)
    const before = up.seen.length
    for (const path of ['/api/agents', '/api/threads']) expect((await api(oauth, path, null)).status).toBe(401)
    expect(up.seen.length).toBe(before)
  })

  test('E6 external-oauth: a ServiceNow-signed JWT mints a session and the edge forwards it as the user token', async () => {
    const token = await signJwt(keys)
    const session = await mint(oauth, '/session/jwt', { token, parentOrigin: ALLOWED })
    expect((await api(oauth, '/api/agents', session)).status).toBe(200)
    const seen = lastSeen('/api/agents')!
    expect(seen.headers['x-user-access-token']).toBe(token)
    expect(seen.headers['x-agents-session']).toBeUndefined()
  })

  test('E7 a replayed jti, a foreign signer, the wrong issuer and an expiring token are refused with 401', async () => {
    const once = await signJwt(keys, { jti: `jti-${Date.now()}` })
    expect((await post(oauth, '/session/jwt', { token: once, parentOrigin: ALLOWED })).status).toBe(200)
    expect((await post(oauth, '/session/jwt', { token: once, parentOrigin: ALLOWED })).status).toBe(401)
    const other = await makeKeys()
    for (const token of [await signJwt(other), await signJwt(keys, { iss: 'https://evil.service-now.com' }), await signJwt(keys, { expInS: 20 })]) {
      expect((await post(oauth, '/session/jwt', { token, parentOrigin: ALLOWED })).status).toBe(401)
    }
    expect((await post(oauth, '/session/jwt', '{nope', sameOrigin(oauth), true)).status).toBe(400)
    expect((await post(oauth, '/session/jwt', 'x'.repeat(9000), sameOrigin(oauth), true)).status).toBe(413)
  })

  test('E8 the mint route is gated by mode (409) and a localhost parent needs the dev flag', async () => {
    expect((await post(oauth, '/session/service', { parentOrigin: ALLOWED })).status).toBe(409)
    expect((await post(service, '/session/jwt', { token: await signJwt(keys), parentOrigin: ALLOWED })).status).toBe(409)
    expect((await post(oauth, '/session/jwt', { token: await signJwt(keys), parentOrigin: HARNESS_PARENT })).status).toBe(403)
    expect((await post(local, '/session/jwt', { token: await signJwt(keys), parentOrigin: HARNESS_PARENT })).status).toBe(200)
  })

  test('E9 a session dies when its instance leaves the allowlist; /oauth and /api/token are absent', async () => {
    const session = await mint(local, '/session/jwt', { token: await signJwt(keys), parentOrigin: HARNESS_PARENT })
    expect((await api(oauth, '/api/agents', session)).status).toBe(401)
    expect((await post(oauth, '/oauth/init', { handle: 'h' })).status).toBe(404)
    const s2 = await mint(oauth, '/session/jwt', { token: await signJwt(keys), parentOrigin: ALLOWED })
    expect((await api(oauth, '/api/token', s2)).status).toBe(404)
    expect((await api(oauth, '/api/%74oken', s2)).status).toBe(404)
    expect((await fetch(oauth.origin + '/index.html')).status).toBe(404)
  })
})

test.describe('B boot refusals', () => {
  const base = { SPCS_BASE: 'http://127.0.0.1:9', SPCS_PAT: STUB_PAT, ALLOWED_ORIGIN: ALLOWED }

  test('B1 a short EDGE_SESSION_SECRET refuses to start', async () => {
    const r = await bootFailure({ ...base, PUBLIC_ORIGIN: 'http://localhost:1', EDGE_SESSION_SECRET: 'short', SERVICENOW_AUTH_MODE: 'pat' })
    expect(r.code).not.toBe(0)
    expect(r.output).toContain('EDGE_SESSION_SECRET')
    expect(r.output).not.toContain(STUB_PAT)
  })

  test('B2 external-oauth without the JWT verification keys refuses to start', async () => {
    const r = await bootFailure({ ...base, PUBLIC_ORIGIN: 'http://localhost:1', EDGE_SESSION_SECRET: STUB_EDGE_SECRET })
    expect(r.code).not.toBe(0)
    expect(r.output).toContain('SERVICENOW_JWT_PUBLIC_KEY')
  })

  test('B3 an unknown auth mode refuses to start', async () => {
    const r = await bootFailure({ ...base, PUBLIC_ORIGIN: 'http://localhost:1', EDGE_SESSION_SECRET: STUB_EDGE_SECRET, SERVICENOW_AUTH_MODE: 'bogus' })
    expect(r.code).not.toBe(0)
    expect(r.output).toContain('SERVICENOW_AUTH_MODE')
  })
})
