// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { Hono } from 'hono'
import { describe, expect, it, vi } from 'vitest'
import { webSdkCredentialResolver, looksLikeJwt } from './auth.js'
import { baseConfig } from '../test/config.js'

vi.mock('@snowflake-agents-embed/cortex-server/snowflake/credential', () => ({
  signSnowflakeKeyPairJwt: vi.fn(async () => 'signed-keypair-jwt'),
}))

const JWT = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.sig'
const SECRET = 's'.repeat(32)

async function resolve(config: ReturnType<typeof baseConfig>, headers: Record<string, string> = {}) {
  const app = new Hono()
  const resolver = webSdkCredentialResolver(config)
  app.get('/x', async (c) => c.json(await resolver.resolve(c)))
  return (await app.request('/x', { headers })).json()
}

describe('looksLikeJwt', () => {
  it('needs three non-empty segments', () => {
    expect(looksLikeJwt(JWT)).toBe(true)
    expect(looksLikeJwt('a.b')).toBe(false)
    expect(looksLikeJwt('a..c')).toBe(false)
  })
})

describe('embedder-jwt', () => {
  const config = baseConfig({ authMode: 'embedder-jwt', serviceToken: 'svc-pat', sharedSecret: SECRET })
  it('forwards a JWT as an OAUTH token', async () => {
    expect(await resolve(config, { 'X-User-Access-Token': JWT })).toEqual({ token: JWT, tokenType: 'OAUTH' })
  })
  it('never falls back to the service PAT', async () => {
    expect(await resolve(config, { 'X-Agents-Session': SECRET })).toEqual({ error: 'Unauthorized', status: 401 })
  })
  it('rejects a non-JWT forwarded token', async () => {
    expect(await resolve(config, { 'X-User-Access-Token': 'pat-like' })).toEqual({ error: 'Unauthorized', status: 401 })
  })
})

describe('pat', () => {
  const config = baseConfig({ authMode: 'pat', serviceToken: 'svc-pat', sharedSecret: SECRET })
  it('needs the edge shared secret', async () => {
    expect(await resolve(config)).toEqual({ error: 'Unauthorized', status: 401 })
    expect(await resolve(config, { 'X-Agents-Session': 'wrong' })).toEqual({ error: 'Unauthorized', status: 401 })
  })
  it('returns the service PAT with the secret', async () => {
    expect(await resolve(config, { 'X-Agents-Session': SECRET })).toEqual({ token: 'svc-pat', tokenType: 'PROGRAMMATIC_ACCESS_TOKEN' })
  })
  it('ignores a client-forwarded token', async () => {
    expect(await resolve(config, { 'X-User-Access-Token': 'mine' })).toEqual({ error: 'Unauthorized', status: 401 })
  })
  it('fails without a configured service token', async () => {
    expect(await resolve({ ...config, serviceToken: undefined }, { 'X-Agents-Session': SECRET })).toEqual({ error: 'Unauthorized', status: 401 })
  })
})

describe('local-pat', () => {
  const config = baseConfig({ authMode: 'local-pat' })
  it('uses a forwarded PAT', async () => {
    expect(await resolve(config, { 'X-User-Access-Token': 'my-pat' })).toEqual({ token: 'my-pat', tokenType: 'PROGRAMMATIC_ACCESS_TOKEN' })
  })
  it('rejects a forwarded JWT', async () => {
    expect(await resolve(config, { 'X-User-Access-Token': JWT })).toEqual({ error: 'Unauthorized', status: 401 })
  })
  it('uses the service PAT when no token is forwarded', async () => {
    expect(await resolve({ ...config, serviceToken: 'svc' })).toEqual({ token: 'svc', tokenType: 'PROGRAMMATIC_ACCESS_TOKEN' })
  })
})

describe('keypair-service', () => {
  const config = baseConfig({ authMode: 'keypair-service', sharedSecret: SECRET, keypair: { user: 'svc', privateKeyPem: 'pem' } })
  it('signs a key-pair JWT behind the shared secret', async () => {
    expect(await resolve(config, { 'X-Agents-Session': SECRET })).toEqual({ token: 'signed-keypair-jwt', tokenType: 'KEYPAIR_JWT' })
    expect(await resolve(config)).toEqual({ error: 'Unauthorized', status: 401 })
  })
  it('fails without key material', async () => {
    expect(await resolve({ ...config, keypair: undefined }, { 'X-Agents-Session': SECRET })).toEqual({ error: 'Unauthorized', status: 401 })
  })
})

describe('oidc', () => {
  it('forwards a JWT as an OAUTH token', async () => {
    expect(await resolve(baseConfig({ authMode: 'oidc' }), { 'X-User-Access-Token': JWT })).toEqual({ token: JWT, tokenType: 'OAUTH' })
  })
})

describe('tenants', () => {
  const tok = (payload: unknown) => `e30.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.sig`
  const agents = [{ fqn: 'DB.S.ACME', displayName: 'DB.S.ACME' }]
  const config = baseConfig({ authMode: 'embedder-jwt', tenants: { acme: { role: 'ACME_R', agents } } })
  const FORBIDDEN = { error: 'This token is not valid for a configured tenant.', status: 403 }
  const good = tok({ tenant: 'acme', scp: 'session:role:ACME_R' })

  it("narrows the credential to the tenant's agents", async () => {
    expect(await resolve(config, { 'X-User-Access-Token': good })).toEqual({ token: good, tokenType: 'OAUTH', agentAllowList: agents })
    expect(await resolve(config, { 'X-User-Access-Token': good, 'X-Agents-Tenant': 'acme' })).toMatchObject({ agentAllowList: agents })
  })
  it('honours a custom claim name', async () => {
    const t = tok({ org: 'acme', scp: ['session:role:ACME_R'] })
    expect(await resolve({ ...config, tenantClaim: 'org' }, { 'X-User-Access-Token': t })).toMatchObject({ agentAllowList: agents })
  })
  it.each([
    ['no tenant claim', tok({ scp: 'session:role:ACME_R' })],
    ['an unknown tenant', tok({ tenant: 'globex', scp: 'session:role:ACME_R' })],
    ['a prototype key', tok({ tenant: 'constructor', scp: 'session:role:ACME_R' })],
    ["another tenant's role", tok({ tenant: 'acme', scp: 'session:role:GLOBEX_R' })],
    ['an undecodable payload', 'a.!!!.c'],
  ])('refuses %s', async (_, t) => {
    expect(await resolve(config, { 'X-User-Access-Token': t })).toEqual(FORBIDDEN)
  })
  it('refuses when the edge asserted a different tenant', async () => {
    expect(await resolve(config, { 'X-User-Access-Token': good, 'X-Agents-Tenant': 'globex' })).toEqual(FORBIDDEN)
  })
})
