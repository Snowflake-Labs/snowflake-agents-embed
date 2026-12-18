// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest'
import { loadNodeConfig } from './config'

const base = {
  PUBLIC_ORIGIN: 'https://edge.example',
  SPCS_BASE: 'https://spcs.example',
  SPCS_PAT: 'pat',
  EDGE_SESSION_SECRET: 'k'.repeat(32),
  ALLOWED_EMBED_ORIGINS: 'https://portal.example',
}

describe('loadNodeConfig', () => {
  it('applies defaults and passes the web-sdk env through', () => {
    const c = loadNodeConfig({ ...base, WEB_SDK_JWT_ISSUER: 'https://iss', WEB_SDK_TENANTS: '{}', TRUSTED_PROXY_HOPS: '1', OTHER: 'x' })
    expect(c).toMatchObject({ publicOrigin: 'https://edge.example', port: 8080, trustedProxyHops: 1 })
    expect(c.staticDir).toMatch(/web-sdk-edge[/\\]dist$/)
    expect(c.env).toMatchObject({ WEB_SDK_AUTH_MODE: 'embedder-jwt', WEB_SDK_JWT_ISSUER: 'https://iss', WEB_SDK_TENANTS: '{}' })
    expect(c.env).not.toHaveProperty('OTHER')
    expect(loadNodeConfig({ ...base, WEB_SDK_EDGE_STATIC_DIR: '/srv/assets' }).staticDir).toBe('/srv/assets')
  })
  it('lists missing keys and requires a long EDGE_SESSION_SECRET', () => {
    expect(() => loadNodeConfig({})).toThrow('PUBLIC_ORIGIN, SPCS_BASE, SPCS_PAT, EDGE_SESSION_SECRET')
    expect(() => loadNodeConfig({ ...base, EDGE_SESSION_SECRET: 'short' })).toThrow('at least 32')
  })
  it('rejects an unknown mode and an empty embed allowlist', () => {
    expect(() => loadNodeConfig({ ...base, WEB_SDK_AUTH_MODE: 'nope' })).toThrow('WEB_SDK_AUTH_MODE')
    expect(() => loadNodeConfig({ ...base, ALLOWED_EMBED_ORIGINS: '*' })).toThrow('ALLOWED_EMBED_ORIGINS')
    expect(loadNodeConfig({ ...base, ALLOWED_EMBED_ORIGINS: '', WEB_SDK_ALLOW_LOCALHOST_ORIGIN: '1' }).env.WEB_SDK_ALLOW_LOCALHOST_ORIGIN).toBe('1')
  })
})
