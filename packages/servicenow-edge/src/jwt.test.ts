// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { looksLikeJwt, resetReplayCache, verifyServiceNowJwt } from './jwt'
import { AUDIENCE, ISSUER, makeKeys, signJwt, type TestKeys } from './test-keys'

let keys: TestKeys
let env: Record<string, string>
beforeAll(async () => {
  keys = await makeKeys()
  env = { SERVICENOW_JWT_PUBLIC_KEY: keys.publicPem, SERVICENOW_JWT_ISSUER: ISSUER, SERVICENOW_JWT_AUDIENCE: AUDIENCE }
})
beforeEach(() => resetReplayCache())

describe('looksLikeJwt', () => {
  it('accepts compact JWS only', () => {
    expect(looksLikeJwt('a.b.c')).toBe(true)
    for (const v of ['a.b', 'a.b.c.d', 'a b.c.d', 7, null, 'x'.repeat(9000) + '.a.b']) expect(looksLikeJwt(v)).toBe(false)
  })
})

describe('verifyServiceNowJwt', () => {
  it('accepts a token from the instance and reports its remaining life', async () => {
    const v = await verifyServiceNowJwt(await signJwt(keys), env as never)
    expect(v).toMatchObject({ ok: true, jwt: { sub: 'ada@example.com' } })
    if (v.ok) expect(v.jwt.expiresInS).toBeGreaterThan(250)
  })
  it('is misconfigured without key, issuer or audience, or with a bad PEM', async () => {
    const t = await signJwt(keys)
    for (const k of ['SERVICENOW_JWT_PUBLIC_KEY', 'SERVICENOW_JWT_ISSUER', 'SERVICENOW_JWT_AUDIENCE']) {
      expect(await verifyServiceNowJwt(t, { ...env, [k]: '' } as never)).toEqual({ ok: false, reason: 'misconfigured' })
    }
    expect(await verifyServiceNowJwt(t, { ...env, SERVICENOW_JWT_PUBLIC_KEY: 'nope' } as never)).toEqual({ ok: false, reason: 'misconfigured' })
  })
  it('accepts a PEM with escaped newlines (one-line env value)', async () => {
    const oneLine = { ...env, SERVICENOW_JWT_PUBLIC_KEY: keys.publicPem.replace(/\n/g, '\\n') }
    expect((await verifyServiceNowJwt(await signJwt(keys), oneLine as never)).ok).toBe(true)
  })
  it('rejects the wrong issuer, audience, signer or a missing sub', async () => {
    const other = await makeKeys()
    for (const t of [
      await signJwt(keys, { iss: 'https://evil.service-now.com' }),
      await signJwt(keys, { aud: 'https://other.snowflakecomputing.com' }),
      await signJwt(other),
      await signJwt(keys, { sub: null }),
    ]) expect(await verifyServiceNowJwt(t, env as never)).toEqual({ ok: false, reason: 'invalid' })
  })
  it('rejects a lifetime over 15 minutes and a token about to expire', async () => {
    expect(await verifyServiceNowJwt(await signJwt(keys, { expInS: 1200 }), env as never)).toEqual({ ok: false, reason: 'invalid' })
    expect(await verifyServiceNowJwt(await signJwt(keys, { expInS: 30 }), env as never)).toEqual({ ok: false, reason: 'expiring' })
  })
  it('refuses a replayed jti but allows tokens without one', async () => {
    const t = await signJwt(keys, { jti: 'j-1' })
    expect((await verifyServiceNowJwt(t, env as never)).ok).toBe(true)
    expect(await verifyServiceNowJwt(t, env as never)).toEqual({ ok: false, reason: 'replayed' })
    const plain = await signJwt(keys)
    expect((await verifyServiceNowJwt(plain, env as never)).ok).toBe(true)
    expect((await verifyServiceNowJwt(plain, env as never)).ok).toBe(true)
  })
})
