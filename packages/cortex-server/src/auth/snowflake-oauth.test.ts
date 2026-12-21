// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect, vi, afterEach } from 'vitest'
import { generateKeyPairSync } from 'node:crypto'
import { decodeJwt } from 'jose'
import { authorizeEndpoint, requestSnowflakeToken, snowflakeScope, tokenEndpoint } from './snowflake-oauth.js'

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

const ok = () => new Response(JSON.stringify({ access_token: 'at', refresh_token: 'rt', expires_in: 900 }), { status: 200 })

describe('snowflake oauth endpoints', () => {
  it('normalize the account into the OAuth host', () => {
    expect(tokenEndpoint('MYORG-MYACCOUNT')).toBe('https://myorg-myaccount.snowflakecomputing.com/oauth/token-request')
    expect(authorizeEndpoint('Org_Acct')).toBe('https://org-acct.snowflakecomputing.com/oauth/authorize')
  })
  it('scopes to a role or role-any', () => {
    expect(snowflakeScope({})).toBe('refresh_token session:role-any')
    expect(snowflakeScope({ role: 'ANALYST' })).toBe('refresh_token session:role:ANALYST')
  })
})

describe('requestSnowflakeToken', () => {
  it('authenticates with Basic when a client secret is set', async () => {
    const fetchMock = vi.fn(async (_u: string, _i: RequestInit) => ok())
    vi.stubGlobal('fetch', fetchMock)
    const t = await requestSnowflakeToken('acct', { clientId: 'cid', clientSecret: 'sec' }, new URLSearchParams({ grant_type: 'refresh_token' }))
    expect(t).toEqual({ access_token: 'at', refresh_token: 'rt', expires_in: 900 })
    const init = fetchMock.mock.calls[0]![1]
    expect((init.headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from('cid:sec').toString('base64')}`)
  })

  it('signs a client assertion bound to the token endpoint when only a key is set', async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
    const fetchMock = vi.fn(async (_u: string, _i: RequestInit) => ok())
    vi.stubGlobal('fetch', fetchMock)
    await requestSnowflakeToken('acct', { clientId: 'cid', privateKeyPem: pem }, new URLSearchParams({ grant_type: 'authorization_code' }))
    const body = fetchMock.mock.calls[0]![1].body as URLSearchParams
    expect(body.get('client_id')).toBe('cid')
    expect(decodeJwt(body.get('client_assertion')!)).toMatchObject({ iss: 'cid', sub: 'cid', aud: tokenEndpoint('acct') })
  })

  it('returns null with no client credential, on an error status, or without an access token', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    expect(await requestSnowflakeToken('acct', { clientId: 'cid' }, new URLSearchParams())).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 }))
    expect(await requestSnowflakeToken('acct', { clientId: 'c', clientSecret: 's' }, new URLSearchParams())).toBeNull()
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 200 }))
    expect(await requestSnowflakeToken('acct', { clientId: 'c', clientSecret: 's' }, new URLSearchParams())).toBeNull()
  })
})
