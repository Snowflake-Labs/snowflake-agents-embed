// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { embedderJwtSettings, looksLikeJwt, maxTtlS, resetJwtCachesForTest, validJwksUrl, verifyBearer } from './jwt'
import { AUDIENCE, ISSUER, makeKeys, signJwt, type TestKeys } from './test-keys'
import { PARENT } from './test-helpers'

// jose's Node build fetches a remote JWKS with node:https, not fetch, so the remote set is mocked.
const remote = vi.hoisted(() => ({ keys: [] as unknown[], down: false }))
vi.mock('jose', async (orig) => {
  const actual = await orig<typeof import('jose')>()
  return {
    ...actual,
    createRemoteJWKSet: () => (header: never, token: never) => {
      if (remote.down) throw new actual.errors.JOSEError('Expected 200 OK from the JSON Web Key Set HTTP response')
      return actual.createLocalJWKSet({ keys: remote.keys as never })(header, token)
    },
  }
})

let rsa: TestKeys
let ec: TestKeys
beforeAll(async () => {
  rsa = await makeKeys('RS256')
  ec = await makeKeys('ES256')
})
afterEach(() => {
  resetJwtCachesForTest()
  vi.unstubAllGlobals()
})

const opts = (keys: TestKeys, over: Partial<Parameters<typeof verifyBearer>[1]> = {}) => ({
  key: { pem: keys.publicPem },
  issuer: ISSUER,
  audience: AUDIENCE,
  parentOrigin: PARENT,
  maxTtlS: 900,
  ...over,
})

describe('looksLikeJwt', () => {
  it('accepts a compact JWS and rejects anything else', () => {
    expect(looksLikeJwt('a.b.c')).toBe(true)
    expect(looksLikeJwt('a.b')).toBe(false)
    expect(looksLikeJwt(42)).toBe(false)
    expect(looksLikeJwt(`${'a'.repeat(8192)}.b.c`)).toBe(false)
  })
})

describe('maxTtlS / validJwksUrl / embedderJwtSettings', () => {
  it('defaults to 900 and refuses values outside 60..3600', () => {
    expect(maxTtlS({})).toBe(900)
    expect(maxTtlS({ WEB_SDK_JWT_MAX_TTL_S: '3600' })).toBe(3600)
    expect(maxTtlS({ WEB_SDK_JWT_MAX_TTL_S: '3601' })).toBeNull()
    expect(maxTtlS({ WEB_SDK_JWT_MAX_TTL_S: 'x' })).toBeNull()
  })
  it('allows https JWKS URLs and loopback http only', () => {
    expect(validJwksUrl('https://idp.example/jwks')).not.toBeNull()
    expect(validJwksUrl('http://localhost:9/jwks')).not.toBeNull()
    expect(validJwksUrl('http://idp.example/jwks')).toBeNull()
    expect(validJwksUrl('nope')).toBeNull()
    expect(validJwksUrl(undefined)).toBeNull()
  })
  it('needs issuer, audience and exactly one key source', () => {
    const base = { WEB_SDK_JWT_ISSUER: ISSUER, WEB_SDK_JWT_AUDIENCE: AUDIENCE }
    expect(embedderJwtSettings({ ...base } as never)).toBeNull()
    expect(embedderJwtSettings({ ...base, WEB_SDK_JWT_PUBLIC_KEY: 'p', WEB_SDK_JWT_JWKS_URL: 'https://x' } as never)).toBeNull()
    expect(embedderJwtSettings({ ...base, WEB_SDK_JWT_PUBLIC_KEY: 'a\\nb' } as never)?.key).toEqual({ pem: 'a\nb' })
    expect(embedderJwtSettings({ ...base, WEB_SDK_JWT_JWKS_URL: 'https://x' } as never)?.key).toEqual({ jwksUrl: 'https://x' })
    expect(embedderJwtSettings({ ...base, WEB_SDK_JWT_PUBLIC_KEY: 'p', WEB_SDK_JWT_MAX_TTL_S: '1' } as never)).toBeNull()
  })
})

describe('verifyBearer', () => {
  it('accepts RS256 and ES256 tokens and reports remaining life', async () => {
    for (const keys of [rsa, ec]) {
      const v = await verifyBearer(await signJwt(keys), opts(keys))
      expect(v.ok).toBe(true)
      if (v.ok) expect(v.expiresInS).toBeGreaterThan(590)
    }
  })
  it('rejects a wrong issuer, audience, key, missing sub, or an unsupported alg', async () => {
    expect(await verifyBearer(await signJwt(rsa, { iss: 'https://evil' }), opts(rsa))).toEqual({ ok: false, reason: 'invalid' })
    expect(await verifyBearer(await signJwt(rsa, { aud: 'other' }), opts(rsa))).toEqual({ ok: false, reason: 'invalid' })
    expect(await verifyBearer(await signJwt(ec), opts(rsa))).toEqual({ ok: false, reason: 'invalid' })
    expect(await verifyBearer(await signJwt(rsa, { sub: null }), opts(rsa))).toEqual({ ok: false, reason: 'invalid' })
    const hs = `${Buffer.from('{"alg":"HS256"}').toString('base64url')}.e30.sig`
    expect(await verifyBearer(hs, opts(rsa))).toEqual({ ok: false, reason: 'invalid' })
    expect(await verifyBearer('not.a.jwt', opts(rsa))).toEqual({ ok: false, reason: 'invalid' })
  })
  it('caps the lifetime, refuses near-expiry and future iat', async () => {
    expect(await verifyBearer(await signJwt(rsa, { expInS: 901 }), opts(rsa))).toEqual({ ok: false, reason: 'invalid' })
    expect(await verifyBearer(await signJwt(rsa, { expInS: 3600 }), opts(rsa, { maxTtlS: undefined }))).toMatchObject({ ok: true })
    expect(await verifyBearer(await signJwt(rsa, { iatOffsetS: -560, expInS: 600 }), opts(rsa))).toEqual({ ok: false, reason: 'expiring' })
    expect(await verifyBearer(await signJwt(rsa, { iatOffsetS: 120 }), opts(rsa))).toEqual({ ok: false, reason: 'invalid' })
  })
  it('honours nbf', async () => {
    const t = await signJwt(rsa, { extra: { nbf: Math.floor(Date.now() / 1000) + 120 } })
    expect(await verifyBearer(t, opts(rsa))).toEqual({ ok: false, reason: 'invalid' })
  })
  it('binds an origin claim to the parent origin', async () => {
    expect(await verifyBearer(await signJwt(rsa, { extra: { origin: PARENT } }), opts(rsa))).toMatchObject({ ok: true })
    expect(await verifyBearer(await signJwt(rsa, { extra: { origin: 'https://evil.example' } }), opts(rsa))).toEqual({
      ok: false,
      reason: 'invalid',
    })
  })
  it('refuses a replayed jti only when the check is on', async () => {
    const t = await signJwt(rsa, { extra: { jti: 'once' } })
    expect(await verifyBearer(t, opts(rsa, { replayCheck: true }))).toMatchObject({ ok: true })
    expect(await verifyBearer(t, opts(rsa, { replayCheck: true }))).toEqual({ ok: false, reason: 'replayed' })
    expect(await verifyBearer(t, opts(rsa))).toMatchObject({ ok: true })
  })
  it('reports a bad PEM as misconfigured and a bad JWKS URL as misconfigured', async () => {
    const t = await signJwt(rsa)
    expect(await verifyBearer(t, opts(rsa, { key: { pem: 'garbage' } }))).toEqual({ ok: false, reason: 'misconfigured' })
    expect(await verifyBearer(t, opts(rsa, { key: { jwksUrl: 'http://idp.example' } }))).toEqual({ ok: false, reason: 'misconfigured' })
  })
  it('verifies against a remote JWKS and maps an outage to unavailable', async () => {
    const t = await signJwt(rsa)
    const remoteOpts = opts(rsa, { key: { jwksUrl: 'https://idp.example/jwks' } })
    remote.keys = [rsa.jwk]
    remote.down = false
    expect(await verifyBearer(t, remoteOpts)).toMatchObject({ ok: true })
    remote.keys = [ec.jwk]
    expect(await verifyBearer(t, remoteOpts)).toEqual({ ok: false, reason: 'invalid' })
    remote.down = true
    expect(await verifyBearer(t, remoteOpts)).toEqual({ ok: false, reason: 'unavailable' })
  })
})
