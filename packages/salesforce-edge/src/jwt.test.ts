// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest'
import { generateKeyPair } from 'jose'
import { looksLikeJwt, verifySalesforceJwt } from './jwt'
import { AUDIENCE, ISSUER, makeKeys, signJwt, type TestKeys } from './test-keys'

let keys: TestKeys
let env: Record<string, string>
beforeAll(async () => {
  keys = await makeKeys()
  env = {
    SPCS_BASE: 'x', SPCS_PAT: 'y',
    SALESFORCE_JWT_PUBLIC_KEY: keys.publicPem,
    SALESFORCE_JWT_ISSUER: ISSUER,
    SALESFORCE_JWT_AUDIENCE: AUDIENCE,
  }
})

describe('verifySalesforceJwt', () => {
  it('accepts a valid token and reports its remaining life', async () => {
    const v = await verifySalesforceJwt(await signJwt(keys), env as never)
    expect(v).toMatchObject({ ok: true, jwt: { sub: 'ada@example.com' } })
    expect(v.ok && v.jwt.expiresInS).toBeGreaterThan(850)
  })
  it('accepts a PEM whose newlines were escaped in an env var', async () => {
    const escaped = { ...env, SALESFORCE_JWT_PUBLIC_KEY: keys.publicPem.replace(/\n/g, '\\n') }
    expect((await verifySalesforceJwt(await signJwt(keys), escaped as never)).ok).toBe(true)
  })
  it.each([
    ['wrong issuer', { iss: 'https://evil.example' }],
    ['wrong audience', { aud: 'https://other.snowflakecomputing.com' }],
    ['missing sub', { sub: null }],
    ['expired', { expInS: -3600 }],
  ])('rejects %s', async (_n, over) => {
    expect(await verifySalesforceJwt(await signJwt(keys, over as never), env as never)).toEqual({ ok: false, reason: 'invalid' })
  })
  it('rejects a token signed by another key', async () => {
    const other = await generateKeyPair('RS256')
    expect(await verifySalesforceJwt(await signJwt(other), env as never)).toEqual({ ok: false, reason: 'invalid' })
  })
  it('rejects a token about to expire', async () => {
    expect(await verifySalesforceJwt(await signJwt(keys, { expInS: 40 }), env as never)).toEqual({ ok: false, reason: 'expiring' })
  })
  it('fails closed when the key, issuer or audience is not configured or the key is junk', async () => {
    const t = await signJwt(keys)
    for (const k of ['SALESFORCE_JWT_PUBLIC_KEY', 'SALESFORCE_JWT_ISSUER', 'SALESFORCE_JWT_AUDIENCE']) {
      expect(await verifySalesforceJwt(t, { ...env, [k]: '' } as never)).toEqual({ ok: false, reason: 'misconfigured' })
    }
    expect(await verifySalesforceJwt(t, { ...env, SALESFORCE_JWT_PUBLIC_KEY: 'junk' } as never)).toEqual({ ok: false, reason: 'misconfigured' })
  })
  it('looksLikeJwt gates shape and size', () => {
    expect(looksLikeJwt('a.b.c')).toBe(true)
    expect(looksLikeJwt('a.b')).toBe(false)
    expect(looksLikeJwt(5)).toBe(false)
    expect(looksLikeJwt('a.b.' + 'c'.repeat(9000))).toBe(false)
  })
})
