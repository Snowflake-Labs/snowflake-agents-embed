import { Hono } from 'hono'
import { describe, expect, it, vi } from 'vitest'
import { jiraCredentialResolver, looksLikeJwt } from './auth.js'
import { baseConfig } from '../test/config.js'

vi.mock('@snowflake-agents-embed/cortex-server/snowflake/credential', () => ({
  signSnowflakeKeyPairJwt: vi.fn(async () => 'signed-keypair-jwt'),
}))

const JWT = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.sig'
const SECRET = 's'.repeat(32)

async function resolve(config: ReturnType<typeof baseConfig>, headers: Record<string, string> = {}) {
  const app = new Hono()
  const resolver = jiraCredentialResolver(config)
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
  it('forwards the edge-signed JWT as an OAUTH token, only alongside the shared secret', async () => {
    expect(await resolve(config, { 'X-User-Access-Token': JWT, 'X-Agents-Session': SECRET })).toEqual({ token: JWT, tokenType: 'OAUTH' })
    expect(await resolve(config, { 'X-User-Access-Token': JWT })).toEqual({ error: 'Unauthorized', status: 401 })
  })
  it('never falls back to the service PAT', async () => {
    expect(await resolve(config, { 'X-Agents-Session': SECRET })).toEqual({ error: 'Unauthorized', status: 401 })
  })
  it('rejects a non-JWT forwarded token', async () => {
    expect(await resolve(config, { 'X-User-Access-Token': 'pat-like', 'X-Agents-Session': SECRET })).toEqual({ error: 'Unauthorized', status: 401 })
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

describe('portal', () => {
  const portal = { keypair: { user: 'PORTAL_SVC', privateKeyPem: 'pem' }, agentFqn: 'DB.S.P' }
  it('runs a portal request as the portal keypair, never the user token or service PAT', async () => {
    const config = baseConfig({ authMode: 'external-oauth', sharedSecret: SECRET, serviceToken: 'svc-pat', portal })
    expect(await resolve(config, { 'X-Jira-Portal': '1', 'X-Agents-Session': SECRET, 'X-User-Access-Token': JWT })).toEqual({ token: 'signed-keypair-jwt', tokenType: 'KEYPAIR_JWT' })
    expect(await resolve(config, { 'X-Jira-Portal': '1', 'X-User-Access-Token': JWT })).toEqual({ error: 'Unauthorized', status: 401 })
    expect(await resolve({ ...config, portal: undefined }, { 'X-Jira-Portal': '1', 'X-Agents-Session': SECRET })).toEqual({ error: 'Unauthorized', status: 401 })
  })
})
