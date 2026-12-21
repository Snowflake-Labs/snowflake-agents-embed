// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
import { generateKeyPairSync } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { createLocalJWKSet, decodeProtectedHeader, exportPKCS8, generateKeyPair, jwtVerify } from 'jose'
import { createOAuthIssuer, ISSUED_TOKEN_MAX_TTL_S, type IssuerKey } from './oauth-issuer'

const ISS = 'https://edge.example.com'
const AUD = 'https://account.snowflakecomputing.com'

async function rsaKey(kid: string): Promise<IssuerKey> {
  const { privateKey } = await generateKeyPair('RS256', { extractable: true })
  return { kid, privateKeyPem: await exportPKCS8(privateKey) }
}

let keyA: IssuerKey
let keyB: IssuerKey

beforeAll(async () => {
  keyA = await rsaKey('a')
  keyB = await rsaKey('b')
})

describe('oauth issuer', () => {
  it('mints a token Snowflake can verify from the published JWKS', async () => {
    const issuer = createOAuthIssuer({ issuer: ISS, audience: AUD, keys: [keyA] })
    const nowMs = Date.now()
    const { token, expiresInS } = await issuer.mint('user@example.com', 'JIRA_USER_ROLE', nowMs)
    const { payload } = await jwtVerify(token, createLocalJWKSet(await issuer.jwks()), { issuer: ISS, audience: AUD })
    expect(payload.sub).toBe('user@example.com')
    expect(payload.scp).toBe('session:role:JIRA_USER_ROLE')
    expect(payload.exp! - payload.iat!).toBe(ISSUED_TOKEN_MAX_TTL_S)
    expect(typeof payload.jti).toBe('string')
    expect(expiresInS).toBe(ISSUED_TOKEN_MAX_TTL_S)
    expect(decodeProtectedHeader(token)).toMatchObject({ alg: 'RS256', kid: 'a' })
  })

  it('signs with the first key and publishes all of them, without private parts', async () => {
    const issuer = createOAuthIssuer({ issuer: ISS, audience: AUD, keys: [keyB, keyA] })
    const { token } = await issuer.mint('u@example.com', 'R')
    expect(decodeProtectedHeader(token).kid).toBe('b')
    const { keys } = await issuer.jwks()
    expect(keys.map((k) => k.kid)).toEqual(['b', 'a'])
    for (const k of keys) {
      expect(Object.keys(k).sort()).toEqual(['alg', 'e', 'kid', 'kty', 'n', 'use'])
    }
  })

  it('accepts a single-line PEM with literal \\n sequences', async () => {
    const oneLine = { kid: 'a', privateKeyPem: keyA.privateKeyPem.replace(/\n/g, '\\n') }
    const issuer = createOAuthIssuer({ issuer: ISS, audience: AUD, keys: [oneLine] })
    await expect(issuer.mint('u@example.com', 'R')).resolves.toHaveProperty('token')
  })

  it.each(['', ' padded@example.com', 'line\nbreak@example.com', 'x'.repeat(257)])('refuses subject %j', async (sub) => {
    const issuer = createOAuthIssuer({ issuer: ISS, audience: AUD, keys: [keyA] })
    await expect(issuer.mint(sub, 'R')).rejects.toThrow('subject is invalid')
  })

  it.each(['', 'ACCOUNTADMIN"', '"QUOTED"', 'a b', '1ROLE'])('refuses role %j', async (role) => {
    const issuer = createOAuthIssuer({ issuer: ISS, audience: AUD, keys: [keyA] })
    await expect(issuer.mint('u@example.com', role)).rejects.toThrow('role is invalid')
  })

  it('refuses a key under 2048 bits', async () => {
    // jose refuses to generate a key this small, so node:crypto makes it.
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 1024 })
    const small = { kid: 'small', privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() }
    const issuer = createOAuthIssuer({ issuer: ISS, audience: AUD, keys: [small] })
    await expect(issuer.mint('u@example.com', 'R')).rejects.toThrow('2048 bits')
  })

  it('refuses bad options up front', () => {
    expect(() => createOAuthIssuer({ issuer: '', audience: AUD, keys: [keyA] })).toThrow('required')
    expect(() => createOAuthIssuer({ issuer: ISS, audience: AUD, keys: [keyA], ttlS: 3600 })).toThrow('TTL')
    expect(() => createOAuthIssuer({ issuer: ISS, audience: AUD, keys: [keyA, { ...keyB, kid: 'a' }] })).toThrow('unique')
  })
})
