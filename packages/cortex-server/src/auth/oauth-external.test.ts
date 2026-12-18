import { describe, expect, it } from 'vitest'
import { Hono } from 'hono'
import { parseExternalOAuth } from '../config/oauth.js'
import { sameUser, externalAuthorizeUrl } from './oauth-external.js'
import { registerOAuthRoutes } from './oauth-routes.js'
import { resetOAuthBroker } from './oauth-broker.js'

const TENANT = '11111111-2222-3333-4444-555555555555'
const base = {
  EXTERNAL_OAUTH_ISSUER: `https://login.microsoftonline.com/${TENANT}/v2.0`,
  EXTERNAL_OAUTH_CLIENT_ID: 'client-1',
  EXTERNAL_OAUTH_AUDIENCE: 'api://snowflake',
  OAUTH_REDIRECT_URI: 'https://edge.example/oauth/callback',
} as NodeJS.ProcessEnv

describe('external-oauth config', () => {
  it('derives Entra endpoints and requires audience', () => {
    const cfg = { externalOauth: parseExternalOAuth(base) }
    expect(cfg.externalOauth?.tokenUrl).toBe(`https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`)
    expect(cfg.externalOauth?.issuers).toContain(`https://sts.windows.net/${TENANT}/`)
    expect(() => parseExternalOAuth({ ...base, EXTERNAL_OAUTH_AUDIENCE: '' })).toThrow(/AUDIENCE/)
    expect(() => parseExternalOAuth({ ...base, EXTERNAL_OAUTH_ISSUER: 'https://evil.example/v2.0' })).toThrow(/Entra/)
  })
})

describe('external-oauth helpers', () => {
  it('compares users case-insensitively', () => {
    expect(sameUser('Alice@X.com', ' alice@x.com ')).toBe(true)
    expect(sameUser('a@x.com', 'b@x.com')).toBe(false)
  })
  it('builds a PKCE authorize URL', () => {
    const cfg = parseExternalOAuth(base)
    const u = new URL(externalAuthorizeUrl(cfg, 'st', 'ch'))
    expect(u.searchParams.get('code_challenge_method')).toBe('S256')
    expect(u.searchParams.get('state')).toBe('st')
  })
})

describe('external-oauth routes', () => {
  it('requires the host user on init and redirects start to the IdP', async () => {
    resetOAuthBroker()
    const app = new Hono()
    registerOAuthRoutes(app, { snowflakeAccount: 'acct', externalOauth: parseExternalOAuth(base) }, { userField: 'hostUser', userLabel: 'Host user' })
    const post = (b: unknown) => app.request('/oauth/init', { method: 'POST', body: JSON.stringify(b), headers: { 'Content-Type': 'application/json' } })
    expect((await post({ handle: 'a'.repeat(64) })).status).toBe(400)
    const ok = await post({ handle: 'a'.repeat(64), hostUser: 'alice@x.com' })
    const { ticket } = (await ok.json()) as { ticket: string }
    const start = await app.request(`/oauth/start?ticket=${ticket}`)
    expect(start.status).toBe(302)
    expect(start.headers.get('location')).toContain('login.microsoftonline.com')
  })
})
