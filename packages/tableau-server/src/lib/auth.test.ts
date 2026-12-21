import { Hono } from 'hono'
import { describe, expect, it, afterEach } from 'vitest'
import { resolveAuth, isAuthFailure, tableauCredentialResolver, looksLikeJwt } from './auth.js'
import { completeSession, handleKeyFor, resetOAuthBroker } from '@snowflake-agents-embed/cortex-server/auth/oauth-broker'
import type { Config } from '../config.js'

const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.sig'

function baseConfig(overrides: Partial<Config> = {}): Config {
  return {
    authMode: 'pat',
    snowflakeAccount: 'acct',
    port: 3000,
    defaultAgentFqn: '',
    agentAllowList: [],
    agentDiscovery: 'dynamic',
    allowServiceTokenFallback: false,
    featureFlags: {
      fileUpload: false, deepResearch: false, skills: false,
      webSearch: false, richComposer: false, nativeStreamFlags: false,
    },
    adminCeiling: { allowSummaryData: true, maxSummaryRows: 500, allowWriteback: false, writebackKinds: [] },
    allowedOrigins: [],
    ...overrides,
  }
}

describe('resolveAuth', () => {
  afterEach(() => resetOAuthBroker())

  it('uses the forwarded token when present, with the token type derived from the credential', async () => {
    const app = new Hono()
    const config = baseConfig({ authMode: 'pat' })
    app.get('/x', (c) => {
      const auth = resolveAuth(c, config)
      return isAuthFailure(auth) ? c.json({ error: auth.error }, auth.status) : c.json(auth)
    })
    const res = await app.request('/x', { headers: { 'X-User-Access-Token': 'user-tok' } })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ token: 'user-tok', tokenType: 'PROGRAMMATIC_ACCESS_TOKEN' })
  })

  it('resolves a snowflake-oauth sid to the real access token held by the broker', async () => {
    completeSession(handleKeyFor('sid-1'), { accessToken: 'real-access-tok', refreshToken: 'r', accessTokenExpiresAt: Date.now() + 60_000 })
    const app = new Hono()
    const config = baseConfig({ authMode: 'snowflake-oauth' })
    app.get('/x', (c) => {
      const auth = resolveAuth(c, config)
      return isAuthFailure(auth) ? c.json({ error: auth.error }, auth.status) : c.json(auth)
    })
    const res = await app.request('/x', { headers: { 'X-User-Access-Token': 'sid-1' } })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ token: 'real-access-tok', tokenType: 'OAUTH' })
  })

  it('rejects an expired snowflake-oauth access token so the client refreshes', async () => {
    completeSession(handleKeyFor('sid-2'), { accessToken: 'stale', refreshToken: 'r', accessTokenExpiresAt: Date.now() - 1 })
    const app = new Hono()
    app.get('/x', (c) => {
      const auth = resolveAuth(c, baseConfig({ authMode: 'snowflake-oauth' }))
      return isAuthFailure(auth) ? c.json({ error: auth.error }, auth.status) : c.json(auth)
    })
    const res = await app.request('/x', { headers: { 'X-User-Access-Token': 'sid-2' } })
    expect(res.status).toBe(401)
  })

  it('rejects a JWT forwarded in pat mode and an unknown sid forwarded in snowflake-oauth', async () => {
    const app = new Hono()
    app.get('/pat', (c) => {
      const auth = resolveAuth(c, baseConfig({ authMode: 'pat' }))
      return isAuthFailure(auth) ? c.json({ error: auth.error }, auth.status) : c.json(auth)
    })
    app.get('/oauth', (c) => {
      const auth = resolveAuth(c, baseConfig({ authMode: 'snowflake-oauth' }))
      return isAuthFailure(auth) ? c.json({ error: auth.error }, auth.status) : c.json(auth)
    })
    expect((await app.request('/pat', { headers: { 'X-User-Access-Token': JWT } })).status).toBe(401)
    expect((await app.request('/oauth', { headers: { 'X-User-Access-Token': 'unknown-sid' } })).status).toBe(401)
  })

  it('refuses the service-token fallback in snowflake-oauth unless the flag is set (the 401 semantics the plan requires)', async () => {
    const app = new Hono()
    const config = baseConfig({
      authMode: 'snowflake-oauth',
      serviceToken: 'service-pat',
      tableauSharedSecret: 'shh',
    })
    app.get('/x', (c) => {
      const auth = resolveAuth(c, config)
      return isAuthFailure(auth) ? c.json({ error: auth.error }, auth.status) : c.json(auth)
    })
    const open = await app.request('/x')
    expect(open.status).toBe(401)
    const withSecret = await app.request('/x', { headers: { 'X-Agents-Session': 'shh' } })
    expect(withSecret.status).toBe(401)
  })

  it('falls back to the service token in snowflake-oauth when TABLEAU_ALLOW_PAT_FALLBACK is on', async () => {
    const app = new Hono()
    const config = baseConfig({
      authMode: 'snowflake-oauth',
      serviceToken: 'service-pat',
      tableauSharedSecret: 'shh',
      allowServiceTokenFallback: true,
    })
    app.get('/x', (c) => {
      const auth = resolveAuth(c, config)
      return isAuthFailure(auth) ? c.json({ error: auth.error }, auth.status) : c.json(auth)
    })
    const open = await app.request('/x')
    expect(open.status).toBe(401)
    const res = await app.request('/x', { headers: { 'X-Agents-Session': 'shh' } })
    expect(await res.json()).toEqual({ token: 'service-pat', tokenType: 'PROGRAMMATIC_ACCESS_TOKEN' })
  })

  it('fails with 401 when there is no forwarded token and no service token', async () => {
    const app = new Hono()
    const config = baseConfig()
    app.get('/x', (c) => {
      const auth = resolveAuth(c, config)
      return isAuthFailure(auth) ? c.json({ error: auth.error }, auth.status) : c.json(auth)
    })
    const res = await app.request('/x')
    expect(res.status).toBe(401)
  })

  it('gates the service-token fallback on a matching X-Agents-Session when tableauSharedSecret is set', async () => {
    const app = new Hono()
    const config = baseConfig({ serviceToken: 'service-pat', tableauSharedSecret: 'shh' })
    app.get('/x', (c) => {
      const auth = resolveAuth(c, config)
      return isAuthFailure(auth) ? c.json({ error: auth.error }, auth.status) : c.json(auth)
    })

    const unauthorized = await app.request('/x')
    expect(unauthorized.status).toBe(401)

    const wrongSecret = await app.request('/x', { headers: { 'X-Agents-Session': 'nope' } })
    expect(wrongSecret.status).toBe(401)

    const authorized = await app.request('/x', { headers: { 'X-Agents-Session': 'shh' } })
    expect(authorized.status).toBe(200)
    expect(await authorized.json()).toEqual({ token: 'service-pat', tokenType: 'PROGRAMMATIC_ACCESS_TOKEN' })
  })

  it('a forwarded X-User-Access-Token still works even when tableauSharedSecret is set and no session header is present', async () => {
    const app = new Hono()
    const config = baseConfig({ tableauSharedSecret: 'shh' })
    app.get('/x', (c) => {
      const auth = resolveAuth(c, config)
      return isAuthFailure(auth) ? c.json({ error: auth.error }, auth.status) : c.json(auth)
    })
    const res = await app.request('/x', { headers: { 'X-User-Access-Token': 'user-tok' } })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ token: 'user-tok', tokenType: 'PROGRAMMATIC_ACCESS_TOKEN' })
  })
})

describe('looksLikeJwt', () => {
  it('requires three non-empty dot-separated segments', () => {
    expect(looksLikeJwt(JWT)).toBe(true)
    expect(looksLikeJwt('user-tok')).toBe(false)
    expect(looksLikeJwt('a.b')).toBe(false)
    expect(looksLikeJwt('a..c')).toBe(false)
  })
})

describe('tableauCredentialResolver', () => {
  it('wraps resolveAuth behind the async SnowflakeCredentialResolver interface', async () => {
    const config = baseConfig({ serviceToken: 'service-pat', tableauSharedSecret: 'shh' })
    const resolver = tableauCredentialResolver(config)
    const app = new Hono()
    app.get('/x', async (c) => c.json(await resolver.resolve(c)))
    const res = await app.request('/x', { headers: { 'X-Agents-Session': 'shh' } })
    expect(await res.json()).toEqual({ token: 'service-pat', tokenType: 'PROGRAMMATIC_ACCESS_TOKEN' })
  })

  it('signs a key-pair JWT when authMode is keypair-service and the session header matches', async () => {
    const { generateKeyPair, exportPKCS8, decodeJwt } = await import('jose')
    const { privateKey } = await generateKeyPair('RS256')
    const pem = await exportPKCS8(privateKey)
    const config = baseConfig({
      authMode: 'keypair-service',
      tableauSharedSecret: 'shh',
      keypair: { user: 'svc', privateKeyPem: pem },
    })
    const resolver = tableauCredentialResolver(config)
    const app = new Hono()
    app.get('/x', async (c) => {
      const result = await resolver.resolve(c)
      return 'error' in result ? c.json({ error: result.error }, result.status) : c.json(result)
    })
    const denied = await app.request('/x')
    expect(denied.status).toBe(401)
    const res = await app.request('/x', { headers: { 'X-Agents-Session': 'shh' } })
    const body = await res.json() as { token: string; tokenType: string }
    expect(body.tokenType).toBe('KEYPAIR_JWT')
    const claims = decodeJwt(body.token)
    expect(claims.iss).toContain('SVC.SHA256:')
    expect(claims.sub).toBe('ACCT.SVC')
  })

  it('propagates a failure through the same shape', async () => {
    const resolver = tableauCredentialResolver(baseConfig())
    const app = new Hono()
    app.get('/x', async (c) => {
      const result = await resolver.resolve(c)
      return 'error' in result ? c.json({ error: result.error }, result.status) : c.json(result)
    })
    const res = await app.request('/x')
    expect(res.status).toBe(401)
  })
})
