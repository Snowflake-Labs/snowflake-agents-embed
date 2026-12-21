import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const jwtVerify = vi.fn()
vi.mock('jose', () => ({
  createRemoteJWKSet: vi.fn(() => 'jwks'),
  jwtVerify: (...a: unknown[]) => jwtVerify(...a),
}))

import { exchangeExternalToken, validateExternalToken } from './oauth-external.js'
import type { ExternalOAuthConfig } from '../config/oauth.js'

const cfg = {
  clientId: 'c1',
  clientSecret: 's1',
  tokenUrl: 'https://idp.example/token',
  jwksUrl: 'https://idp.example/keys',
  issuers: ['https://idp.example/'],
  audience: 'api://sf',
  scope: 'api://sf/.default offline_access',
} as unknown as ExternalOAuthConfig

describe('exchangeExternalToken', () => {
  const fetchMock = vi.fn()
  beforeEach(() => vi.stubGlobal('fetch', fetchMock))
  afterEach(() => {
    fetchMock.mockReset()
    vi.unstubAllGlobals()
  })

  it('adds client credentials and defaults expires_in', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ access_token: 'at' }) })
    const body = new URLSearchParams({ grant_type: 'authorization_code' })
    const out = await exchangeExternalToken(cfg, body)
    expect(out).toEqual({ access_token: 'at', refresh_token: undefined, expires_in: 600 })
    expect(body.get('client_id')).toBe('c1')
    expect(body.get('client_secret')).toBe('s1')
    expect(body.get('scope')).toBeNull()
  })

  it('sets scope on refresh and omits a missing client secret', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ access_token: 'at', refresh_token: 'rt', expires_in: 5 }) })
    const body = new URLSearchParams({ grant_type: 'refresh_token' })
    const out = await exchangeExternalToken({ ...cfg, clientSecret: undefined } as ExternalOAuthConfig, body)
    expect(out?.refresh_token).toBe('rt')
    expect(out?.expires_in).toBe(5)
    expect(body.get('scope')).toBe(cfg.scope)
    expect(body.has('client_secret')).toBe(false)
  })

  it('returns null on a non-OK response or a missing access_token', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false })
    expect(await exchangeExternalToken(cfg, new URLSearchParams())).toBeNull()
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({}) })
    expect(await exchangeExternalToken(cfg, new URLSearchParams())).toBeNull()
  })
})

describe('validateExternalToken', () => {
  it('verifies with issuer, audience and RS256 and returns the upn', async () => {
    jwtVerify.mockResolvedValue({ payload: { upn: 'a@x.com' } })
    expect(await validateExternalToken(cfg, 't')).toEqual({ upn: 'a@x.com' })
    expect(jwtVerify.mock.calls[0][2]).toMatchObject({ issuer: cfg.issuers, audience: 'api://sf', algorithms: ['RS256'] })
  })

  it('falls back to preferred_username, then email', async () => {
    jwtVerify.mockResolvedValueOnce({ payload: { preferred_username: 'p@x.com' } })
    expect((await validateExternalToken(cfg, 't')).upn).toBe('p@x.com')
    jwtVerify.mockResolvedValueOnce({ payload: { email: 'e@x.com' } })
    expect((await validateExternalToken(cfg, 't')).upn).toBe('e@x.com')
  })

  it('rejects a token with no login claim', async () => {
    jwtVerify.mockResolvedValue({ payload: {} })
    await expect(validateExternalToken(cfg, 't')).rejects.toThrow(/upn/)
  })
})
