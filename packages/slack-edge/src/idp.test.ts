import { describe, expect, it, vi } from 'vitest'
import { PermanentRefreshError, TransientRefreshError } from '@snowflake-agents-embed/edge-core/account-link'
import { exchangeCode, idpFor, refreshWith, type FetchFn } from './idp'

const sf = {
  SPCS_BASE: 'https://spcs.example',
  SPCS_PAT: 'pat',
  SNOWFLAKE_ACCOUNT_URL: 'https://acct.snowflakecomputing.com/',
  SNOWFLAKE_OAUTH_CLIENT_ID: 'sf-id',
  SNOWFLAKE_OAUTH_CLIENT_SECRET: 'sf-secret',
}
const entra = {
  SPCS_BASE: 'https://spcs.example',
  SPCS_PAT: 'pat',
  EXTERNAL_OAUTH_TENANT_ID: 'contoso.onmicrosoft.com',
  EXTERNAL_OAUTH_CLIENT_ID: 'e-id',
  EXTERNAL_OAUTH_CLIENT_SECRET: 'e-secret',
  EXTERNAL_OAUTH_SCOPE: 'api://snowflake/session:scope:analyst',
}
const params = { redirectUri: 'https://edge.example/link/callback', state: 'st', challenge: 'ch' }

function must<T>(v: T | string): T {
  if (typeof v === 'string') throw new Error(`missing ${v}`)
  return v
}

describe('idpFor', () => {
  it('builds the Snowflake authorize URL with PKCE and refresh_token scope', () => {
    const u = new URL(must(idpFor(sf, 'snowflake-oauth')).authorizeUrl(params))
    expect(u.origin + u.pathname).toBe('https://acct.snowflakecomputing.com/oauth/authorize')
    expect(u.searchParams.get('scope')).toBe('refresh_token')
    expect(u.searchParams.get('code_challenge_method')).toBe('S256')
    expect(u.searchParams.get('redirect_uri')).toBe(params.redirectUri)
    const scoped = new URL(must(idpFor({ ...sf, SNOWFLAKE_OAUTH_SCOPE: 'session:role:ANALYST' }, 'snowflake-oauth')).authorizeUrl(params))
    expect(scoped.searchParams.get('scope')).toBe('refresh_token session:role:ANALYST')
  })

  it('uses the hyphen form of an underscore account host', () => {
    const u = new URL(must(idpFor({ ...sf, SNOWFLAKE_ACCOUNT_URL: 'https://org-my_acct.snowflakecomputing.com' }, 'snowflake-oauth')).authorizeUrl(params))
    expect(u.origin).toBe('https://org-my-acct.snowflakecomputing.com')
  })

  it('builds the Entra authorize URL with offline_access', () => {
    const u = new URL(must(idpFor(entra, 'external-oauth')).authorizeUrl(params))
    expect(u.origin + u.pathname).toBe('https://login.microsoftonline.com/contoso.onmicrosoft.com/oauth2/v2.0/authorize')
    expect(u.searchParams.get('scope')).toBe('api://snowflake/session:scope:analyst offline_access')
  })

  it('names the first missing setting', () => {
    expect(idpFor({ ...sf, SNOWFLAKE_ACCOUNT_URL: 'http://x' }, 'snowflake-oauth')).toBe('SNOWFLAKE_ACCOUNT_URL')
    expect(idpFor({ ...sf, SNOWFLAKE_OAUTH_CLIENT_ID: '' }, 'snowflake-oauth')).toBe('SNOWFLAKE_OAUTH_CLIENT_ID')
    expect(idpFor({ ...sf, SNOWFLAKE_OAUTH_CLIENT_SECRET: '' }, 'snowflake-oauth')).toBe('SNOWFLAKE_OAUTH_CLIENT_SECRET')
    expect(idpFor({ ...entra, EXTERNAL_OAUTH_TENANT_ID: 'a/b' }, 'external-oauth')).toBe('EXTERNAL_OAUTH_TENANT_ID')
    expect(idpFor({ ...entra, EXTERNAL_OAUTH_CLIENT_ID: '' }, 'external-oauth')).toBe('EXTERNAL_OAUTH_CLIENT_ID')
    expect(idpFor({ ...entra, EXTERNAL_OAUTH_CLIENT_SECRET: '' }, 'external-oauth')).toBe('EXTERNAL_OAUTH_CLIENT_SECRET')
    expect(idpFor({ ...entra, EXTERNAL_OAUTH_SCOPE: ' ' }, 'external-oauth')).toBe('EXTERNAL_OAUTH_SCOPE')
  })
})

describe('exchangeCode', () => {
  it('posts the code with Basic auth to Snowflake and returns the tokens', async () => {
    const fetchFn = vi.fn<FetchFn>(async () => Response.json({ access_token: 'at', expires_in: 900, refresh_token: 'rt' }))
    const t = await exchangeCode(must(idpFor(sf, 'snowflake-oauth')), fetchFn, { code: 'c', redirectUri: 'r', verifier: 'v' })
    expect(t).toEqual({ accessToken: 'at', expiresIn: 900, refreshToken: 'rt' })
    const [url, init] = fetchFn.mock.calls[0]
    expect(url).toBe('https://acct.snowflakecomputing.com/oauth/token-request')
    expect((init?.headers as Record<string, string>).Authorization).toBe(`Basic ${btoa('sf-id:sf-secret')}`)
    const form = new URLSearchParams(init?.body as string)
    expect(form.get('grant_type')).toBe('authorization_code')
    expect(form.get('code_verifier')).toBe('v')
  })

  it('posts client credentials in the Entra form body', async () => {
    const fetchFn = vi.fn<FetchFn>(async () => Response.json({ access_token: 'at' }))
    const t = await exchangeCode(must(idpFor(entra, 'external-oauth')), fetchFn, { code: 'c', redirectUri: 'r', verifier: 'v' })
    expect(t).toEqual({ accessToken: 'at', expiresIn: 600, refreshToken: undefined })
    const form = new URLSearchParams(fetchFn.mock.calls[0][1]?.body as string)
    expect(form.get('client_secret')).toBe('e-secret')
  })

  it('returns null on a non-200, a missing token, non-JSON or a network error', async () => {
    const idp = must(idpFor(sf, 'snowflake-oauth'))
    const p = { code: 'c', redirectUri: 'r', verifier: 'v' }
    expect(await exchangeCode(idp, async () => Response.json({ error: 'invalid_grant' }, { status: 400 }), p)).toBeNull()
    expect(await exchangeCode(idp, async () => Response.json({}), p)).toBeNull()
    expect(await exchangeCode(idp, async () => new Response('<html>'), p)).toBeNull()
    expect(await exchangeCode(idp, async () => { throw new Error('down') }, p)).toBeNull()
  })
})

describe('refreshWith', () => {
  const idp = must(idpFor(sf, 'snowflake-oauth'))

  it('returns rotated tokens', async () => {
    const fn = refreshWith(idp, async () => Response.json({ access_token: 'a2', expires_in: 60, refresh_token: 'r2' }))
    expect(await fn('r1')).toEqual({ accessToken: 'a2', expiresIn: 60, refreshToken: 'r2' })
  })

  it('treats 400, 401 and invalid_grant as permanent', async () => {
    for (const res of [
      () => Response.json({}, { status: 400 }),
      () => Response.json({}, { status: 401 }),
      () => Response.json({ error: 'invalid_grant' }, { status: 200 }),
    ]) {
      await expect(refreshWith(idp, async () => res())('r')).rejects.toBeInstanceOf(PermanentRefreshError)
    }
  })

  it('treats a network error, 429, 5xx and a missing token as transient', async () => {
    for (const fetchFn of [
      async () => { throw new Error('down') },
      async () => new Response('', { status: 429 }),
      async () => new Response('', { status: 503 }),
      async () => Response.json({}),
    ] as FetchFn[]) {
      await expect(refreshWith(idp, fetchFn)('r')).rejects.toBeInstanceOf(TransientRefreshError)
    }
  })
})
