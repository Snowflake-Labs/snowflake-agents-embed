// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { SignJWT, createLocalJWKSet, exportJWK, exportPKCS8, generateKeyPair, jwtVerify, type KeyLike } from 'jose'
import { beforeAll, describe, expect, it } from 'vitest'
import { accessOk, handle, type Env } from './index.js'

const TEAM = 'team.cloudflareaccess.com'
const AUD = 'aud-tag'
let accessKey: KeyLike
let keys: ReturnType<typeof createLocalJWKSet>
let signer: { publicKey: KeyLike; pem: string }
let env: Env

async function accessJwt(over: { aud?: string; iss?: string; exp?: number; key?: KeyLike } = {}) {
  return new SignJWT({})
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setIssuer(over.iss ?? `https://${TEAM}`)
    .setAudience(over.aud ?? AUD)
    .setExpirationTime(over.exp ?? Math.floor(Date.now() / 1000) + 300)
    .sign(over.key ?? accessKey)
}

const req = (path: string, headers: Record<string, string> = {}, method = 'GET') =>
  new Request(`https://demo.example${path}`, { method, headers })

beforeAll(async () => {
  const a = await generateKeyPair('RS256')
  accessKey = a.privateKey
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(a.publicKey)), kid: 'k1', alg: 'RS256' }] })
  const s = await generateKeyPair('RS256', { extractable: true })
  signer = { publicKey: s.publicKey, pem: await exportPKCS8(s.privateKey) }
  env = {
    ASSETS: { fetch: async () => new Response('<html>page</html>', { headers: { 'content-type': 'text/html' } }) },
    EDGE_URL: 'https://edge.example',
    DEMO_SUBJECT: 'DEMO_USER',
    DEMO_ROLE: 'DEMO_ROLE',
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD: AUD,
    WEB_SDK_JWT_PRIVATE_KEY: signer.pem,
    WEB_SDK_JWT_ISSUER: 'https://portal.example',
    WEB_SDK_JWT_AUDIENCE: 'agents-aud',
  }
})

describe('access gate', () => {
  it('rejects a missing header', async () => {
    expect(await accessOk(req('/'), env, keys)).toBe(false)
    expect((await handle(req('/dev/token'), env, keys)).status).toBe(403)
  })
  it('rejects a wrong audience, wrong issuer, expired and foreign-signed token', async () => {
    const other = (await generateKeyPair('RS256')).privateKey
    for (const bad of <Parameters<typeof accessJwt>[0][]>[{ aud: 'other' }, { iss: 'https://evil.example' }, { exp: Math.floor(Date.now() / 1000) - 60 }, { key: other }]) {
      const h = { 'Cf-Access-Jwt-Assertion': await accessJwt(bad) }
      expect(await accessOk(req('/', h), env, keys)).toBe(false)
    }
  })
  it('fails closed while the placeholders are unset', async () => {
    const h = { 'Cf-Access-Jwt-Assertion': await accessJwt() }
    expect(await accessOk(req('/', h), { ...env, ACCESS_AUD: 'REPLACE_WITH_ACCESS_AUD_TAG' }, keys)).toBe(false)
  })
})

describe('routes behind a valid Access JWT', () => {
  const ok = async (extra: Record<string, string> = {}) => ({ 'Cf-Access-Jwt-Assertion': await accessJwt(), ...extra })

  it('serves config and the page', async () => {
    const cfg = await handle(req('/config.json', await ok()), env, keys)
    expect(await cfg.json()).toEqual({ edgeUrl: 'https://edge.example', jwt: true })
    const page = await handle(req('/', await ok()), env, keys)
    expect(await page.text()).toContain('page')
    expect(page.headers.get('x-content-type-options')).toBe('nosniff')
  })

  it('mints a token for the fixed subject and role, ignoring the request', async () => {
    const res = await handle(req('/dev/token?sub=ADMIN&role=ACCOUNTADMIN', await ok({ 'sec-fetch-site': 'same-origin' })), env, keys)
    const { token, expiresIn } = (await res.json()) as { token: string; expiresIn: number }
    expect(expiresIn).toBe(600)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const { payload } = await jwtVerify(token, signer.publicKey, { issuer: env.WEB_SDK_JWT_ISSUER, audience: env.WEB_SDK_JWT_AUDIENCE })
    expect(payload.sub).toBe('DEMO_USER')
    expect(payload.scp).toBe('session:role:DEMO_ROLE')
    expect(payload.jti).toBeTruthy()
  })

  it('refuses cross-site and non-GET token requests', async () => {
    expect((await handle(req('/dev/token', await ok({ 'sec-fetch-site': 'cross-site' })), env, keys)).status).toBe(403)
    expect((await handle(req('/dev/token', await ok(), 'POST'), env, keys)).status).toBe(403)
  })
})
