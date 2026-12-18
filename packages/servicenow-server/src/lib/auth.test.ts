import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { completeSession, handleKeyFor, resetOAuthBroker } from '@snowflake-agents-embed/cortex-server/auth/oauth-broker'
import { servicenowCredentialResolver, looksLikeJwt } from './auth.js'
import { baseConfig } from '../test/config.js'

vi.mock('@snowflake-agents-embed/cortex-server/snowflake/credential', () => ({
  signSnowflakeKeyPairJwt: vi.fn(async () => 'signed-keypair-jwt'),
}))

const JWT = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.sig'
const SECRET = 's'.repeat(32)
const DENIED = { error: 'Unauthorized', status: 401 }

async function resolve(config: ReturnType<typeof baseConfig>, headers: Record<string, string> = {}) {
  const app = new Hono()
  const resolver = servicenowCredentialResolver(config)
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

describe('external-oauth', () => {
  const config = baseConfig({ authMode: 'external-oauth', serviceToken: 'svc-pat', sharedSecret: SECRET })
  it('forwards the ServiceNow JWT as an OAUTH token', async () => {
    expect(await resolve(config, { 'X-User-Access-Token': JWT })).toEqual({ token: JWT, tokenType: 'OAUTH' })
  })
  it('never falls back to the service PAT', async () => {
    expect(await resolve(config, { 'X-Agents-Session': SECRET })).toEqual(DENIED)
  })
  it('rejects a non-JWT forwarded token', async () => {
    expect(await resolve(config, { 'X-User-Access-Token': 'pat-like' })).toEqual(DENIED)
  })
})

describe('snowflake-oauth', () => {
  afterEach(() => resetOAuthBroker())
  const config = baseConfig({ authMode: 'snowflake-oauth', serviceToken: 'svc-pat', sharedSecret: SECRET })
  it('resolves a broker handle to the held access token', async () => {
    completeSession(handleKeyFor('sid-1'), { accessToken: 'real', refreshToken: 'r', accessTokenExpiresAt: Date.now() + 60_000 })
    expect(await resolve(config, { 'X-User-Access-Token': 'sid-1' })).toEqual({ token: 'real', tokenType: 'OAUTH' })
  })
  it('rejects an expired or unknown handle and never uses the service PAT', async () => {
    completeSession(handleKeyFor('sid-2'), { accessToken: 'stale', refreshToken: 'r', accessTokenExpiresAt: Date.now() - 1 })
    expect(await resolve(config, { 'X-User-Access-Token': 'sid-2' })).toEqual(DENIED)
    expect(await resolve(config, { 'X-User-Access-Token': 'unknown' })).toEqual(DENIED)
    expect(await resolve(config, { 'X-Agents-Session': SECRET })).toEqual(DENIED)
  })
})

describe('pat', () => {
  const config = baseConfig({ authMode: 'pat', serviceToken: 'svc-pat', sharedSecret: SECRET })
  it('needs the edge shared secret', async () => {
    expect(await resolve(config)).toEqual(DENIED)
    expect(await resolve(config, { 'X-Agents-Session': 'wrong' })).toEqual(DENIED)
  })
  it('returns the service PAT with the secret', async () => {
    expect(await resolve(config, { 'X-Agents-Session': SECRET })).toEqual({ token: 'svc-pat', tokenType: 'PROGRAMMATIC_ACCESS_TOKEN' })
  })
  it('ignores a client-forwarded token', async () => {
    expect(await resolve(config, { 'X-User-Access-Token': 'mine' })).toEqual(DENIED)
  })
  it('fails without a configured service token', async () => {
    expect(await resolve({ ...config, serviceToken: undefined }, { 'X-Agents-Session': SECRET })).toEqual(DENIED)
  })
})

describe('local-pat', () => {
  const config = baseConfig({ authMode: 'local-pat' })
  it('uses a forwarded PAT', async () => {
    expect(await resolve(config, { 'X-User-Access-Token': 'my-pat' })).toEqual({ token: 'my-pat', tokenType: 'PROGRAMMATIC_ACCESS_TOKEN' })
  })
  it('rejects a forwarded JWT', async () => {
    expect(await resolve(config, { 'X-User-Access-Token': JWT })).toEqual(DENIED)
  })
  it('uses the service PAT when no token is forwarded', async () => {
    expect(await resolve({ ...config, serviceToken: 'svc' })).toEqual({ token: 'svc', tokenType: 'PROGRAMMATIC_ACCESS_TOKEN' })
  })
})

describe('keypair-service', () => {
  const config = baseConfig({ authMode: 'keypair-service', sharedSecret: SECRET, keypair: { user: 'svc', privateKeyPem: 'pem' } })
  it('signs a key-pair JWT behind the shared secret', async () => {
    expect(await resolve(config, { 'X-Agents-Session': SECRET })).toEqual({ token: 'signed-keypair-jwt', tokenType: 'KEYPAIR_JWT' })
    expect(await resolve(config)).toEqual(DENIED)
  })
  it('fails without key material', async () => {
    expect(await resolve({ ...config, keypair: undefined }, { 'X-Agents-Session': SECRET })).toEqual(DENIED)
  })
})
