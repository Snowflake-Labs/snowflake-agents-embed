// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { exportJWK, generateKeyPair, SignJWT, type KeyLike } from 'jose'
import { defaultRuntime } from '@snowflake-agents-embed/edge-core/runtime'
import { resetIssuerForTest } from './issuer'
import { route } from './proxy'
import { openSapSession } from './session'
import { baseEnv, browser, mintRequest, PARENT, SECRET } from './test-helpers'
import { makeIssuerPem } from './test-keys'
import { openHandoff, parseJwks, resetHandoffCache, verifyXsuaaToken, looksLikeHandoff } from './xsuaa'

const XS_ISS = 'https://acme.authentication.eu10.hana.ondemand.com/oauth/token'
const XS_AUD = 'sb-sfagents!t123'
let signing: KeyLike
let other: KeyLike
let env: Record<string, string>

interface Over { iss?: string; aud?: string[]; user?: string | null; origin?: string; email?: string; scope?: string[]; expInS?: number; lifeS?: number; kid?: string; key?: KeyLike }

async function xsuaaToken(over: Over = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const life = over.lifeS ?? 3600
  const claims: Record<string, unknown> = { origin: over.origin ?? 'sap.default', scope: over.scope ?? ['sfagents!t123.User'], cid: 'sb-sfagents!t123' }
  if (over.email !== undefined) claims.email = over.email
  if (over.user !== null) claims.user_name = over.user ?? 'alice'
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'RS256', kid: over.kid ?? 'xs1' })
    .setIssuer(over.iss ?? XS_ISS)
    .setAudience(over.aud ?? [XS_AUD, 'other-app'])
    .setIssuedAt(now - (life - (over.expInS ?? 600)))
    .setExpirationTime(now + (over.expInS ?? 600))
    .sign(over.key ?? signing)
}

beforeAll(async () => {
  const a = await generateKeyPair('RS256', { extractable: true })
  signing = a.privateKey
  other = (await generateKeyPair('RS256', { extractable: true })).privateKey
  const jwk = { ...(await exportJWK(a.publicKey)), kid: 'xs1', alg: 'RS256', use: 'sig' }
  env = {
    ...baseEnv,
    SAP_JWT_ISSUERS: JSON.stringify({ 'sap:S4H/100': { keys: [{ publicKey: 'unused' }] } }),
    SAP_JWT_AUDIENCE: 'https://edge.example',
    SAP_USER_MAP: JSON.stringify({ 'XSUAA/SAP.DEFAULT/ALICE': 'ALICE_SF' }),
    SAP_OAUTH_ISSUER: 'https://edge.example',
    SAP_OAUTH_AUDIENCE: 'https://acct.snowflakecomputing.com',
    SAP_OAUTH_ROLE: 'AGENT_ROLE',
    SAP_OAUTH_KEY_ID: 'edge-1',
    SAP_OAUTH_PRIVATE_KEY: await makeIssuerPem(),
    SAP_XSUAA_JWKS: JSON.stringify({ keys: [jwk] }),
    SAP_XSUAA_ISSUER: XS_ISS,
    SAP_XSUAA_AUDIENCE: XS_AUD,
  }
})
beforeEach(() => {
  resetHandoffCache()
  resetIssuerForTest()
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true })))
})
afterEach(() => vi.unstubAllGlobals())

const call = (req: Request, e: Record<string, string> = env) => route(req, e as never, defaultRuntime) as Promise<Response>
const xsuaa = (token: string | null, e: Record<string, string> = env, init: RequestInit = {}) =>
  call(new Request('https://edge.example/session/xsuaa', { method: 'POST', headers: token ? { Authorization: `Bearer ${token}` } : {}, ...init }), e)

describe('verifyXsuaaToken', () => {
  it('accepts a token for this app and returns the user', async () => {
    expect(await verifyXsuaaToken(await xsuaaToken({ email: 'a@example.com' }), env)).toEqual({ ok: true, userName: 'alice', origin: 'sap.default', email: 'a@example.com' })
  })
  it('falls back to the client id when aud lacks the app, and rejects when neither matches', async () => {
    expect((await verifyXsuaaToken(await xsuaaToken({ aud: ['x'] }), env)).ok).toBe(true)
    expect((await verifyXsuaaToken(await xsuaaToken({ aud: ['x'] }), { ...env, SAP_XSUAA_AUDIENCE: 'sb-other' })).ok).toBe(false)
  })
  it('rejects a foreign key, issuer, expired token, missing user and over-long lifetime', async () => {
    for (const over of [{ key: other }, { iss: 'https://evil.example/oauth/token' }, { expInS: -120 }, { user: null }, { lifeS: 90 * 24 * 3600, expInS: 600 }]) {
      expect(await verifyXsuaaToken(await xsuaaToken(over), env)).toEqual({ ok: false, reason: 'invalid' })
    }
  })
  it('enforces the required scope when configured', async () => {
    const scoped = { ...env, SAP_XSUAA_SCOPE: 'sfagents!t123.User' }
    expect((await verifyXsuaaToken(await xsuaaToken(), scoped)).ok).toBe(true)
    expect((await verifyXsuaaToken(await xsuaaToken({ scope: ['other'] }), scoped)).ok).toBe(false)
  })
  it('refuses RS256 downgrade games: an HS256 token signed with a public value is invalid', async () => {
    const hs = await new SignJWT({ user_name: 'alice' }).setProtectedHeader({ alg: 'HS256', kid: 'xs1' }).setIssuer(XS_ISS).setAudience(XS_AUD)
      .setIssuedAt().setExpirationTime('10m').sign(new TextEncoder().encode('x'.repeat(32)))
    expect(await verifyXsuaaToken(hs, env)).toEqual({ ok: false, reason: 'invalid' })
  })
  it('sanitizes a hostile origin claim to default', async () => {
    expect(await verifyXsuaaToken(await xsuaaToken({ origin: 'a/b c' }), env)).toMatchObject({ ok: true, origin: 'default' })
  })
  it('reports missing configuration', async () => {
    for (const key of ['SAP_XSUAA_JWKS', 'SAP_XSUAA_ISSUER', 'SAP_XSUAA_AUDIENCE']) {
      expect(await verifyXsuaaToken(await xsuaaToken(), { ...env, [key]: '' })).toEqual({ ok: false, reason: 'misconfigured' })
    }
  })
})

describe('parseJwks / looksLikeHandoff', () => {
  it('parses a JWKS and rejects the rest', () => {
    expect(parseJwks('{"keys":[{"kty":"RSA"}]}')).not.toBeNull()
    for (const bad of [undefined, '', 'nope', '{}', '{"keys":[]}', '[]']) expect(parseJwks(bad)).toBeNull()
  })
  it('tells a five-part JWE from a three-part JWT', () => {
    expect(looksLikeHandoff('a.b.c.d.e')).toBe(true)
    expect(looksLikeHandoff('a.b.c')).toBe(false)
    expect(looksLikeHandoff(5)).toBe(false)
  })
})

describe('POST /session/xsuaa', () => {
  it('maps the user and returns a 60 s handoff the SPA exchanges at /session/jwt', async () => {
    const res = await xsuaa(await xsuaaToken())
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    const { handoff, expiresIn } = (await res.json()) as { handoff: string; expiresIn: number }
    expect(expiresIn).toBe(60)
    expect(looksLikeHandoff(handoff)).toBe(true)
    const minted = await call(mintRequest('/session/jwt', { token: handoff, parentOrigin: PARENT }))
    expect(minted.status).toBe(200)
    const { session } = (await minted.json()) as { session: string }
    expect(await openSapSession(session, SECRET)).toMatchObject({ m: 'user', po: PARENT, u: 'XSUAA/SAP.DEFAULT/ALICE' })
  })
  it('a handoff works once', async () => {
    const { handoff } = (await (await xsuaa(await xsuaaToken())).json()) as { handoff: string }
    expect((await call(mintRequest('/session/jwt', { token: handoff, parentOrigin: PARENT }))).status).toBe(200)
    expect((await call(mintRequest('/session/jwt', { token: handoff, parentOrigin: PARENT }))).status).toBe(401)
  })
  it('a handoff is bound to the allowed origins like any session', async () => {
    const { handoff } = (await (await xsuaa(await xsuaaToken())).json()) as { handoff: string }
    expect((await call(mintRequest('/session/jwt', { token: handoff, parentOrigin: 'https://evil.example' }))).status).toBe(403)
  })
  it('an expired handoff and a handoff from another secret are refused', async () => {
    const { handoff } = (await (await xsuaa(await xsuaaToken())).json()) as { handoff: string }
    expect(await openHandoff(handoff, SECRET, Math.floor(Date.now() / 1000))).not.toBeNull()
    resetHandoffCache()
    expect(await openHandoff(handoff, 'z'.repeat(48))).toBeNull()
    vi.useFakeTimers()
    vi.setSystemTime(Date.now() + 120_000)
    try { expect(await openHandoff(handoff, SECRET)).toBeNull() } finally { vi.useRealTimers() }
  })
  it('403s a user with no mapping, unless the email fallback is on', async () => {
    const token = () => xsuaaToken({ user: 'bob', email: 'bob@example.com' })
    expect((await xsuaa(await token())).status).toBe(403)
    expect((await xsuaa(await token(), { ...env, SAP_MAP_EMAIL: '1' })).status).toBe(200)
  })
  it('401s a missing, malformed or invalid bearer without calling upstream', async () => {
    expect((await xsuaa(null)).status).toBe(401)
    expect((await xsuaa('nope')).status).toBe(401)
    expect((await xsuaa(await xsuaaToken({ key: other }))).status).toBe(401)
    expect((await xsuaa(await xsuaaToken({ iss: 'https://evil.example' }))).status).toBe(401)
    expect(fetch).not.toHaveBeenCalled()
  })
  it('does not accept the token from a cookie or the body', async () => {
    const t = await xsuaaToken()
    expect((await xsuaa(null, env, { headers: { Cookie: `token=${t}` }, body: JSON.stringify({ token: t }) })).status).toBe(401)
  })
  it('409s outside external-oauth, 405s a GET, and 500s on bad configuration', async () => {
    expect((await xsuaa(await xsuaaToken(), { ...env, SAP_AUTH_MODE: 'pat' })).status).toBe(409)
    expect((await call(browser('/session/xsuaa'))).status).toBe(405)
    expect((await xsuaa(await xsuaaToken(), { ...env, SAP_XSUAA_JWKS: '' })).status).toBe(500)
    expect((await xsuaa(await xsuaaToken(), { ...env, SAP_USER_MAP: 'nope' })).status).toBe(500)
    expect((await xsuaa(await xsuaaToken(), { ...env, EDGE_SESSION_SECRET: '' })).status).toBe(500)
    expect((await xsuaa(await xsuaaToken(), { ...env, SPCS_BASE: '' })).status).toBe(500)
  })
  it('a malformed 5-part token at /session/jwt is a 401, not a crash', async () => {
    expect((await call(mintRequest('/session/jwt', { token: 'a.b.c.d.e', parentOrigin: PARENT }))).status).toBe(401)
  })
})
