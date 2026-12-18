// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { looksLikeJwt, parseIssuers, resetReplayCache, verifyAbapJwt } from './abap-jwt'
import { AUDIENCE, ISSUER, issuersJson, KID, makeKeys, signAbapJwt, type TestKeys } from './test-keys'

let keys: TestKeys
let other: TestKeys
let env: { SAP_JWT_ISSUERS: string; SAP_JWT_AUDIENCE: string }

beforeAll(async () => {
  keys = await makeKeys()
  other = await makeKeys()
  env = { SAP_JWT_ISSUERS: issuersJson(keys.publicPem), SAP_JWT_AUDIENCE: AUDIENCE }
})
beforeEach(resetReplayCache)

describe('verifyAbapJwt', () => {
  it('accepts an ABAP-signed token and returns the SAP identity', async () => {
    const v = await verifyAbapJwt(await signAbapJwt(keys), env)
    expect(v).toMatchObject({ ok: true, jwt: { iss: ISSUER, sub: 'ALICE', sid: 'S4H', client: '100', email: 'ada@example.com' } })
    if (v.ok) expect(v.jwt.expiresInS).toBeGreaterThan(100)
  })
  it('rejects a token signed by another key, issuer or audience', async () => {
    for (const token of [
      await signAbapJwt(other),
      await signAbapJwt(keys, { iss: 'sap:EVIL/100' }),
      await signAbapJwt(keys, { aud: 'https://other.example' }),
    ]) {
      expect(await verifyAbapJwt(token, env)).toEqual({ ok: false, reason: 'invalid' })
    }
  })
  it('rejects missing identity claims and a missing jti', async () => {
    for (const over of [{ sub: null }, { sid: null }, { cli: null }, { jti: null }] as const) {
      expect((await verifyAbapJwt(await signAbapJwt(keys, over), env)).ok).toBe(false)
    }
  })
  it('rejects sid/cli claims that do not match the verified issuer', async () => {
    // Signed by the trusted sap:S4H/100 key, but claiming another system's (or client's) users.
    for (const over of [{ sid: 'PRD' }, { cli: '200' }, { sid: 's4h' }, { sid: 'XSUAA', cli: 'default' }]) {
      expect(await verifyAbapJwt(await signAbapJwt(keys, over), env)).toEqual({ ok: false, reason: 'invalid' })
    }
    // Two trusted systems: system A's key cannot mint for system B.
    const two = {
      ...env,
      SAP_JWT_ISSUERS: JSON.stringify({
        [ISSUER]: { keys: [{ kid: KID, publicKey: keys.publicPem }] },
        'sap:PRD/100': { keys: [{ kid: 'p1', publicKey: other.publicPem }] },
      }),
    }
    expect((await verifyAbapJwt(await signAbapJwt(keys, { sid: 'PRD' }), two)).ok).toBe(false)
    expect((await verifyAbapJwt(await signAbapJwt(keys, { iss: 'sap:PRD/100', sid: 'PRD' }), two)).ok).toBe(false)
    expect((await verifyAbapJwt(await signAbapJwt(other, { iss: 'sap:PRD/100', sid: 'PRD', kid: 'p1' }), two)).ok).toBe(true)
  })
  it('refuses the XSUAA namespace even from a configured sap:XSUAA issuer', async () => {
    const x = { ...env, SAP_JWT_ISSUERS: issuersJson(keys.publicPem, KID, 'sap:XSUAA/default') }
    expect(await verifyAbapJwt(await signAbapJwt(keys, { iss: 'sap:XSUAA/default', sid: 'XSUAA', cli: 'default' }), x))
      .toEqual({ ok: false, reason: 'invalid' })
  })
  it('rejects a token that lives too long or is about to expire', async () => {
    expect(await verifyAbapJwt(await signAbapJwt(keys, { expInS: 900 }), env)).toEqual({ ok: false, reason: 'invalid' })
    expect(await verifyAbapJwt(await signAbapJwt(keys, { expInS: 10 }), env)).toEqual({ ok: false, reason: 'expiring' })
  })
  it('accepts a token once', async () => {
    const token = await signAbapJwt(keys, { jti: 'one' })
    expect((await verifyAbapJwt(token, env)).ok).toBe(true)
    expect(await verifyAbapJwt(token, env)).toEqual({ ok: false, reason: 'replayed' })
  })
  it('selects the key by kid so a rotation keeps both working', async () => {
    const rotating = {
      ...env,
      SAP_JWT_ISSUERS: JSON.stringify({
        [ISSUER]: { keys: [{ kid: KID, publicKey: keys.publicPem }, { kid: 'k2', publicKey: other.publicPem }] },
      }),
    }
    expect((await verifyAbapJwt(await signAbapJwt(keys), rotating)).ok).toBe(true)
    expect((await verifyAbapJwt(await signAbapJwt(other, { kid: 'k2' }), rotating)).ok).toBe(true)
    // Wrong kid for the signing key, or no kid with two keys configured: never guess.
    expect((await verifyAbapJwt(await signAbapJwt(other, { kid: KID }), rotating)).ok).toBe(false)
    expect((await verifyAbapJwt(await signAbapJwt(keys, { kid: null }), rotating)).ok).toBe(false)
  })
  it('allows a missing kid with a single configured key', async () => {
    expect((await verifyAbapJwt(await signAbapJwt(keys, { kid: null }), env)).ok).toBe(true)
  })
  it('reports missing configuration', async () => {
    const token = await signAbapJwt(keys)
    expect(await verifyAbapJwt(token, {} as never)).toEqual({ ok: false, reason: 'misconfigured' })
    expect(await verifyAbapJwt(token, { ...env, SAP_JWT_AUDIENCE: '' })).toEqual({ ok: false, reason: 'misconfigured' })
    expect(await verifyAbapJwt(token, { ...env, SAP_JWT_ISSUERS: 'nope' })).toEqual({ ok: false, reason: 'misconfigured' })
  })
})

describe('parseIssuers / looksLikeJwt', () => {
  it('rejects malformed issuer configuration', () => {
    for (const raw of [undefined, '', '[]', '{}', '{"a":{}}', '{"a":{"keys":[]}}', '{"a":{"keys":[{}]}}', '{"a":{"keys":[{"kid":"","publicKey":"x"}]}}']) {
      expect(parseIssuers(raw)).toBeNull()
    }
    expect(parseIssuers(issuersJson('pem'))?.get(ISSUER)).toEqual([{ kid: KID, publicKey: 'pem' }])
  })
  it('pre-checks the compact form', () => {
    expect(looksLikeJwt('a.b.c')).toBe(true)
    for (const v of ['a.b', '', 5, `${'a'.repeat(9000)}.b.c`, 'a b.c.d']) expect(looksLikeJwt(v)).toBe(false)
  })
})
