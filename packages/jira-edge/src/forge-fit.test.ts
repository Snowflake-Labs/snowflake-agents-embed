// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { exportJWK, generateKeyPair, SignJWT, type KeyLike } from 'jose'
import { FORGE_FIT_ISSUER, FORGE_JWKS_URL, fitSettings, resetFitCachesForTest, verifyForgeFit, type FitSettings } from './forge-fit'

const APP_ARI = 'ari:cloud:ecosystem::app/0b9f2c3e-1111-4222-8333-444455556666'
const INSTALL = 'ari:cloud:ecosystem::installation/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const API_BASE = 'https://api.atlassian.com/ex/jira/11111111-2222-4333-8444-555555555555'

let server: Server
let jwksUrl: string
let forgeKey: KeyLike
let otherKey: KeyLike

beforeAll(async () => {
  const forge = await generateKeyPair('RS256')
  const unrelated = await generateKeyPair('RS256')
  forgeKey = forge.privateKey
  otherKey = (await generateKeyPair('RS256')).privateKey
  const jwks = JSON.stringify({
    keys: [
      { ...(await exportJWK(forge.publicKey)), kid: 'forge', alg: 'RS256' },
      { ...(await exportJWK(unrelated.publicKey)), kid: 'x', alg: 'RS256' },
    ],
  })
  server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(jwks))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  jwksUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/jwks.json`
})

afterAll(() => new Promise<void>((r) => server.close(() => r())))
beforeEach(() => resetFitCachesForTest())

function settings(over: Partial<FitSettings> = {}): FitSettings {
  return {
    ...fitSettings({
      JIRA_FORGE_APP_ARI: APP_ARI,
      JIRA_ALLOWED_INSTALLATIONS: INSTALL,
      JIRA_FIT_JWKS_URL: jwksUrl,
      JIRA_ALLOW_TEST_FIT_ISSUER: '1',
    })!,
    ...over,
  }
}

interface FitOpts {
  /** Sign with a key the JWKS does not publish under this kid. */
  wrongKey?: boolean
  iss?: string
  aud?: string
  ttlS?: number
  jti?: string | null
  claims?: Record<string, unknown>
}

async function fit(o: FitOpts = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const jwt = new SignJWT({
    app: { installationId: INSTALL, apiBaseUrl: API_BASE, environment: { type: 'PRODUCTION' } },
    principal: '712020:abc',
    ...o.claims,
  })
    .setProtectedHeader({ alg: 'RS256', kid: 'forge' })
    .setIssuer(o.iss ?? FORGE_FIT_ISSUER)
    .setAudience(o.aud ?? APP_ARI)
    .setIssuedAt(now)
    .setExpirationTime(now + (o.ttlS ?? 25))
  if (o.jti !== null) jwt.setJti(o.jti ?? crypto.randomUUID())
  return jwt.sign(o.wrongKey ? otherKey : forgeKey)
}

describe('fitSettings', () => {
  it('uses the Forge JWKS and PRODUCTION by default', () => {
    const s = fitSettings({ JIRA_FORGE_APP_ARI: APP_ARI, JIRA_ALLOWED_INSTALLATIONS: `${INSTALL}, other` })!
    expect(s.jwksUrl.href).toBe(FORGE_JWKS_URL)
    expect([...s.environments]).toEqual(['PRODUCTION'])
    expect(s.installations.has(INSTALL) && s.installations.has('other') && s.installations.has('ari:cloud:ecosystem::installation/other')).toBe(true)
    expect(s.testIssuer).toBe(false)
  })

  it.each([
    ['a bare app UUID', { JIRA_FORGE_APP_ARI: '0b9f2c3e-1111-4222-8333-444455556666', JIRA_ALLOWED_INSTALLATIONS: INSTALL }],
    ['no installations', { JIRA_FORGE_APP_ARI: APP_ARI, JIRA_ALLOWED_INSTALLATIONS: ' , ' }],
    ['a test JWKS without the flag', { JIRA_FORGE_APP_ARI: APP_ARI, JIRA_ALLOWED_INSTALLATIONS: INSTALL, JIRA_FIT_JWKS_URL: 'http://127.0.0.1:1/j' }],
    [
      'a non-loopback test JWKS',
      { JIRA_FORGE_APP_ARI: APP_ARI, JIRA_ALLOWED_INSTALLATIONS: INSTALL, JIRA_FIT_JWKS_URL: 'https://evil.example/j', JIRA_ALLOW_TEST_FIT_ISSUER: '1' },
    ],
  ])('refuses %s', (_name, env) => {
    expect(fitSettings(env)).toBeNull()
  })
})

describe('verifyForgeFit', () => {
  it('accepts a valid FIT and returns the invocation', async () => {
    const v = await verifyForgeFit(await fit(), settings(), { replayCheck: true })
    expect(v).toMatchObject({
      ok: true,
      invocation: { accountId: '712020:abc', installationId: INSTALL, environment: 'PRODUCTION', apiBaseUrl: API_BASE },
    })
  })

  it('matches an installation listed as the bare UUID from forge install list', async () => {
    const bare = fitSettings({ JIRA_FORGE_APP_ARI: APP_ARI, JIRA_ALLOWED_INSTALLATIONS: INSTALL.split('/')[1], JIRA_FIT_JWKS_URL: jwksUrl, JIRA_ALLOW_TEST_FIT_ISSUER: '1' })!
    expect((await verifyForgeFit(await fit(), bare)).ok).toBe(true)
  })

  it('reads the signed module key from app.module, else context.moduleKey', async () => {
    const app = { installationId: INSTALL, apiBaseUrl: API_BASE, environment: { type: 'PRODUCTION' } }
    const fromApp = await verifyForgeFit(await fit({ claims: { app: { ...app, module: { type: 'jira:issuePanel', key: 'm-app' } }, context: { moduleKey: 'm-ctx' } } }), settings())
    expect(fromApp.ok && fromApp.invocation.moduleKey).toBe('m-app')
    const fromCtx = await verifyForgeFit(await fit({ claims: { app, context: { moduleKey: 'm-ctx' } } }), settings())
    expect(fromCtx.ok && fromCtx.invocation.moduleKey).toBe('m-ctx')
    const none = await verifyForgeFit(await fit({ claims: { app } }), settings())
    expect(none.ok && none.invocation.moduleKey).toBeUndefined()
  })

  it('accepts a trigger delivery without a principal', async () => {
    const v = await verifyForgeFit(await fit({ claims: { principal: undefined } }), settings())
    expect(v.ok && v.invocation.accountId).toBeUndefined()
  })

  it.each<[string, FitOpts]>([
    ['another signing key', { wrongKey: true }],
    ['the wrong issuer', { iss: 'someone/else' }],
    ['the wrong audience', { aud: 'ari:cloud:ecosystem::app/00000000-0000-4000-8000-000000000000' }],
    ['an expired token', { ttlS: -60 }],
    ['a long-lived token', { ttlS: 3600 }],
    ['no jti', { jti: null }],
    ['an apiBaseUrl off api.atlassian.com', { claims: { app: { installationId: INSTALL, apiBaseUrl: 'https://evil.example/ex', environment: { type: 'PRODUCTION' } } } }],
    ['an empty principal', { claims: { principal: '' } }],
  ])('rejects %s as invalid', async (_name, o) => {
    expect(await verifyForgeFit(await fit(o), settings({ testIssuer: false }))).toEqual({ ok: false, reason: 'invalid' })
  })

  it('rejects an installation that is not allowed', async () => {
    const token = await fit({ claims: { app: { installationId: 'ari:other', apiBaseUrl: API_BASE, environment: { type: 'PRODUCTION' } } } })
    expect(await verifyForgeFit(token, settings())).toEqual({ ok: false, reason: 'forbidden' })
  })

  it('rejects a development environment unless allowed', async () => {
    const token = await fit({ claims: { app: { installationId: INSTALL, apiBaseUrl: API_BASE, environment: { type: 'development' } } } })
    expect(await verifyForgeFit(token, settings())).toEqual({ ok: false, reason: 'forbidden' })
    expect((await verifyForgeFit(token, settings({ environments: new Set(['DEVELOPMENT']) }))).ok).toBe(true)
  })

  it('rejects a replayed jti only when asked to', async () => {
    const token = await fit()
    expect((await verifyForgeFit(token, settings(), { replayCheck: true })).ok).toBe(true)
    expect(await verifyForgeFit(token, settings(), { replayCheck: true })).toEqual({ ok: false, reason: 'replayed' })
    expect((await verifyForgeFit(token, settings())).ok).toBe(true)
  })

  it('rejects a non-JWT without touching the JWKS', async () => {
    expect(await verifyForgeFit('not a jwt', settings({ jwksUrl: new URL('http://127.0.0.1:1/') }))).toEqual({ ok: false, reason: 'invalid' })
  })

  it('reports a JWKS outage as unavailable, not invalid', async () => {
    expect(await verifyForgeFit(await fit(), settings({ jwksUrl: new URL('http://127.0.0.1:1/jwks.json') }))).toEqual({
      ok: false,
      reason: 'unavailable',
    })
  })
})
