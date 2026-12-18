// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { oidcJwksUrl, resetOidcCacheForTest } from './oidc'

const ISS = 'https://idp.example/tenant'
const env = { WEB_SDK_OIDC_ISSUER: ISS, WEB_SDK_OIDC_AUDIENCE: 'api://agents' } as never
afterEach(() => {
  resetOidcCacheForTest()
  vi.unstubAllGlobals()
})

describe('oidcJwksUrl', () => {
  it('needs an https issuer and an audience', async () => {
    expect(await oidcJwksUrl({} as never)).toEqual({ ok: false, reason: 'misconfigured' })
    expect(await oidcJwksUrl({ WEB_SDK_OIDC_ISSUER: 'http://idp.example', WEB_SDK_OIDC_AUDIENCE: 'a' } as never)).toEqual({
      ok: false,
      reason: 'misconfigured',
    })
  })
  it('prefers an explicit JWKS URL', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    expect(await oidcJwksUrl({ ...(env as object), WEB_SDK_OIDC_JWKS_URL: 'https://idp.example/k' } as never)).toEqual({
      ok: true,
      jwksUrl: 'https://idp.example/k',
    })
    expect(await oidcJwksUrl({ ...(env as object), WEB_SDK_OIDC_JWKS_URL: 'http://idp.example/k' } as never)).toMatchObject({ ok: false })
    expect(fetch).not.toHaveBeenCalled()
  })
  it('discovers and caches the JWKS URL for 10 minutes', async () => {
    const fetch = vi.fn(async () => Response.json({ issuer: ISS, jwks_uri: 'https://idp.example/keys' }))
    vi.stubGlobal('fetch', fetch)
    expect(await oidcJwksUrl(env, 0)).toEqual({ ok: true, jwksUrl: 'https://idp.example/keys' })
    expect(await oidcJwksUrl(env, 599_000)).toEqual({ ok: true, jwksUrl: 'https://idp.example/keys' })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(String((fetch.mock.calls[0] as unknown[])[0])).toBe(`${ISS}/.well-known/openid-configuration`)
    await oidcJwksUrl(env, 601_000)
    expect(fetch).toHaveBeenCalledTimes(2)
  })
  it('refuses a document for another issuer and maps fetch failures to unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ issuer: 'https://evil', jwks_uri: 'https://idp.example/keys' })))
    expect(await oidcJwksUrl(env)).toEqual({ ok: false, reason: 'misconfigured' })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 500 })))
    expect(await oidcJwksUrl(env)).toEqual({ ok: false, reason: 'unavailable' })
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('net') }))
    expect(await oidcJwksUrl(env)).toEqual({ ok: false, reason: 'unavailable' })
  })
})
