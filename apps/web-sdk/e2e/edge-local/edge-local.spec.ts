// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
/**
 * E1-E9: the real Node edge in front of a stub SPCS. Framing headers, mint admission, JWT verification,
 * what reaches the upstream, and boot refusals. No browser except E9.
 */
import { expect, test } from '@playwright/test'
import { exportSPKI, generateKeyPair, SignJWT, type KeyLike } from 'jose'
import {
  ALLOWED, STUB_EDGE_SECRET, STUB_PAT, STUB_SHARED_SECRET,
  assembleAssets, bootFailure, startEdge, startUpstream, type Edge, type Upstream,
} from './stack.js'

const ISSUER = 'https://portal.example/agents'
const AUDIENCE = 'snowflake-agents'

let keys: { publicPem: string; privateKey: KeyLike }
let assets: ReturnType<typeof assembleAssets>
let upstream: Upstream
let jwtEdge: Edge
let patEdge: Edge

async function sign(c: { iss?: string; aud?: string; expInS?: number; jti?: string } = {}): Promise<string> {
  const iat = Math.floor(Date.now() / 1000)
  const jwt = new SignJWT(c.jti ? { jti: c.jti } : {})
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(c.iss ?? ISSUER)
    .setAudience(c.aud ?? AUDIENCE)
    .setSubject('ada@portal.example')
    .setIssuedAt(iat)
    .setExpirationTime(iat + (c.expInS ?? 600))
  return jwt.sign(keys.privateKey)
}

const sameOrigin = (edge: Edge) => ({ origin: edge.origin, 'sec-fetch-site': 'same-origin' })

function post(edge: Edge, path: string, body: unknown, headers: Record<string, string> = sameOrigin(edge)) {
  return fetch(`${edge.origin}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

async function mint(edge: Edge, path: string, body: Record<string, unknown>): Promise<string> {
  const res = await post(edge, path, body)
  expect(res.status, await res.clone().text()).toBe(200)
  return ((await res.json()) as { session: string }).session
}

function api(edge: Edge, path: string, session?: string, init: RequestInit = {}) {
  return fetch(`${edge.origin}${path}`, {
    ...init,
    headers: { ...sameOrigin(edge), ...(session ? { 'x-edge-session': session } : {}), ...(init.headers as Record<string, string>) },
  })
}

const lastSeen = (path: string) => [...upstream.seen].reverse().find((s) => s.path.startsWith(path))

test.beforeAll(async () => {
  const pair = await generateKeyPair('RS256', { extractable: true })
  keys = { publicPem: await exportSPKI(pair.publicKey), privateKey: pair.privateKey }
  assets = assembleAssets()
  upstream = await startUpstream()
  const common = {
    SPCS_BASE: upstream.base, SPCS_PAT: STUB_PAT, EDGE_SESSION_SECRET: STUB_EDGE_SECRET,
    ALLOWED_EMBED_ORIGINS: ALLOWED, WEB_SDK_EDGE_STATIC_DIR: assets.dir,
  }
  jwtEdge = await startEdge({
    ...common, WEB_SDK_AUTH_MODE: 'embedder-jwt',
    WEB_SDK_JWT_ISSUER: ISSUER, WEB_SDK_JWT_AUDIENCE: AUDIENCE, WEB_SDK_JWT_PUBLIC_KEY: keys.publicPem,
  })
  patEdge = await startEdge({ ...common, WEB_SDK_AUTH_MODE: 'pat', WEB_SDK_SHARED_SECRET: STUB_SHARED_SECRET })
})

test.afterAll(async () => {
  await Promise.all([jwtEdge?.stop(), patEdge?.stop()])
  await upstream?.close()
  assets?.cleanup()
})

test('E1 /embed/ may be framed only by the allowed origins; /sdk.js is public and unframeable', async () => {
  const embed = await fetch(`${jwtEdge.origin}/embed/`)
  expect(embed.status).toBe(200)
  expect(embed.headers.get('content-security-policy')).toContain(`frame-ancestors ${ALLOWED}`)
  expect(await embed.text()).toContain('<div id="root"')

  const sdk = await fetch(`${jwtEdge.origin}/sdk.js`)
  expect(sdk.status).toBe(200)
  expect(sdk.headers.get('access-control-allow-origin')).toBe('*')
  expect(sdk.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")

  const redirect = await fetch(`${jwtEdge.origin}/embed`, { redirect: 'manual' })
  expect(redirect.status).toBe(308)
  for (const p of ['/', '/index.html', '/embed%2F..%2Fsdk.js', '//embed/']) {
    expect((await fetch(`${jwtEdge.origin}${p}`)).status, p).toBe(404)
  }
})

test('E2 /session/info reports the mode and refuses writes', async () => {
  const info = await api(jwtEdge, '/session/info')
  expect(await info.json()).toEqual({ mode: 'embedder-jwt', perUserHistory: true })
  expect((await post(jwtEdge, '/session/info', {})).status).toBe(405)
})

test('E3 mint admission: same-origin only, an allowed parent, the right mode, a small body', async () => {
  const token = await sign()
  const ok = { token, parentOrigin: ALLOWED }
  expect((await post(jwtEdge, '/session/jwt', ok, { origin: jwtEdge.origin })).status).toBe(403)
  expect((await post(jwtEdge, '/session/jwt', ok, { origin: ALLOWED, 'sec-fetch-site': 'cross-site' })).status).toBe(403)

  const badParent = await post(jwtEdge, '/session/jwt', { token, parentOrigin: 'https://evil.example' })
  expect(badParent.status).toBe(403)
  expect(await badParent.json()).toEqual({ error: 'Forbidden parent origin' })

  expect((await post(jwtEdge, '/session/service', { parentOrigin: ALLOWED })).status).toBe(409)
  expect((await post(patEdge, '/session/jwt', ok)).status).toBe(409)
  expect((await post(jwtEdge, '/session/jwt', JSON.stringify({ token: 'x'.repeat(9000), parentOrigin: ALLOWED }))).status).toBe(413)
})

test('E4 a bad embedder JWT is refused with 401', async () => {
  const cases = {
    expired: await sign({ expInS: 30 }),
    issuer: await sign({ iss: 'https://other.example' }),
    audience: await sign({ aud: 'someone-else' }),
    ttl: await sign({ expInS: 3000 }),
    garbage: 'not.a.jwt',
  }
  for (const [name, token] of Object.entries(cases)) {
    expect((await post(jwtEdge, '/session/jwt', { token, parentOrigin: ALLOWED })).status, name).toBe(401)
  }
  const once = await sign({ jti: `e4-${Date.now()}` })
  await mint(jwtEdge, '/session/jwt', { token: once, parentOrigin: ALLOWED })
  const again = await post(jwtEdge, '/session/jwt', { token: once, parentOrigin: ALLOWED })
  expect(again.status).toBe(401)
  expect(await again.json()).toEqual({ error: 'Token already used' })
})

test('E5 a JWT session forwards the embedder token, never the PAT to the browser, and strips client tenancy', async () => {
  const token = await sign()
  const session = await mint(jwtEdge, '/session/jwt', { token, parentOrigin: ALLOWED })
  const res = await api(jwtEdge, '/api/threads', session, {
    headers: { 'x-agents-session': 'forged', 'x-agents-tenant': 'acme', 'x-user-access-token': 'forged' },
  })
  expect(res.status).toBe(200)
  expect(res.headers.get('set-cookie')).toBeNull()
  expect(await res.text()).not.toContain(STUB_PAT)

  const seen = lastSeen('/api/threads')
  expect(seen?.headers['x-user-access-token']).toBe(token)
  expect(seen?.headers.authorization).toContain(STUB_PAT)
  expect(seen?.headers['x-agents-session']).toBeUndefined()
  expect(seen?.headers['x-agents-tenant']).toBeUndefined()
})

test('E6 /api needs a session except GET /api/config, and a session is bound to the edge origin', async () => {
  expect((await api(jwtEdge, '/api/config')).status).toBe(200)
  expect((await api(jwtEdge, '/api/threads')).status).toBe(401)
  expect((await api(jwtEdge, '/api/threads', 'garbage')).status).toBe(401)
  const session = await mint(jwtEdge, '/session/jwt', { token: await sign(), parentOrigin: ALLOWED })
  const foreign = await fetch(`${jwtEdge.origin}/api/threads`, { headers: { origin: ALLOWED, 'x-edge-session': session } })
  expect(foreign.status).toBe(403)
  expect((await api(patEdge, '/api/threads', session)).status).toBe(401)
})

test('E7 service mode adds the shared secret upstream and no user token', async () => {
  const session = await mint(patEdge, '/session/service', { parentOrigin: ALLOWED })
  expect((await api(patEdge, '/api/agents', session)).status).toBe(200)
  const seen = lastSeen('/api/agents')
  expect(seen?.headers['x-agents-session']).toBe(STUB_SHARED_SECRET)
  expect(seen?.headers['x-user-access-token']).toBeUndefined()
  expect(await (await api(patEdge, '/session/info')).json()).toEqual({ mode: 'pat', perUserHistory: false })
})

test('E8 the edge refuses to boot on an unsafe config', async () => {
  const base = { SPCS_BASE: 'http://127.0.0.1:9', SPCS_PAT: STUB_PAT, PUBLIC_ORIGIN: 'http://localhost:1' }
  const cases: Record<string, [Record<string, string>, RegExp]> = {
    shortSecret: [{ ...base, EDGE_SESSION_SECRET: 'short', WEB_SDK_AUTH_MODE: 'pat', ALLOWED_EMBED_ORIGINS: ALLOWED }, /at least 32/],
    badMode: [{ ...base, EDGE_SESSION_SECRET: STUB_EDGE_SECRET, WEB_SDK_AUTH_MODE: 'anon', ALLOWED_EMBED_ORIGINS: ALLOWED }, /WEB_SDK_AUTH_MODE/],
    noOrigins: [{ ...base, EDGE_SESSION_SECRET: STUB_EDGE_SECRET, WEB_SDK_AUTH_MODE: 'pat' }, /ALLOWED_EMBED_ORIGINS/],
  }
  for (const [name, [env, message]] of Object.entries(cases)) {
    const r = await bootFailure(env)
    expect(r.code, name).not.toBe(0)
    expect(r.output, name).toMatch(message)
  }
})
