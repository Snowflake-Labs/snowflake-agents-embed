// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest'
import { loadNodeConfig } from './config'

const base = {
  PUBLIC_ORIGIN: 'https://edge.example',
  SPCS_BASE: 'https://spcs.example',
  SPCS_PAT: 'pat',
  EDGE_SESSION_SECRET: 'k'.repeat(32),
  ALLOWED_ORIGIN: 'https://dev1.service-now.com',
  SERVICENOW_AUTH_MODE: 'pat',
}
const jwt = { SERVICENOW_JWT_PUBLIC_KEY: 'pem', SERVICENOW_JWT_ISSUER: 'https://dev1.service-now.com', SERVICENOW_JWT_AUDIENCE: 'https://a.snowflakecomputing.com' }

describe('loadNodeConfig', () => {
  it('applies defaults and passes the ServiceNow env through', () => {
    const c = loadNodeConfig({ ...base, SERVICENOW_SHARED_SECRET: 'x', TRUSTED_PROXY_HOPS: '1', OTHER: 'x' })
    expect(c).toMatchObject({ publicOrigin: 'https://edge.example', port: 8080, trustedProxyHops: 1 })
    expect(c.staticDir).toMatch(/servicenow-edge[/\\]dist$/)
    expect(c.env).toMatchObject({ SERVICENOW_AUTH_MODE: 'pat', SERVICENOW_SHARED_SECRET: 'x', ALLOWED_ORIGIN: base.ALLOWED_ORIGIN })
    expect(c.env).not.toHaveProperty('OTHER')
    expect(loadNodeConfig({ ...base, SERVICENOW_EDGE_STATIC_DIR: '/srv/assets' }).staticDir).toBe('/srv/assets')
  })
  it('lists missing keys and requires a long EDGE_SESSION_SECRET', () => {
    expect(() => loadNodeConfig({})).toThrow('PUBLIC_ORIGIN, SPCS_BASE, SPCS_PAT, EDGE_SESSION_SECRET')
    expect(() => loadNodeConfig({ ...base, EDGE_SESSION_SECRET: 'short' })).toThrow('at least 32')
  })
  it('rejects an unknown mode and an empty instance allowlist', () => {
    expect(() => loadNodeConfig({ ...base, SERVICENOW_AUTH_MODE: 'nope' })).toThrow('SERVICENOW_AUTH_MODE')
    expect(() => loadNodeConfig({ ...base, ALLOWED_ORIGIN: '*' })).toThrow('ALLOWED_ORIGIN')
    expect(loadNodeConfig({ ...base, ALLOWED_ORIGIN: '', SERVICENOW_ALLOW_LOCALHOST_ORIGIN: '1' }).env.SERVICENOW_ALLOW_LOCALHOST_ORIGIN).toBe('1')
  })
  it('defaults to external-oauth, which needs the JWT verification keys', () => {
    const { SERVICENOW_AUTH_MODE: _m, ...noMode } = base
    expect(() => loadNodeConfig(noMode)).toThrow('SERVICENOW_JWT_PUBLIC_KEY')
    expect(loadNodeConfig({ ...noMode, ...jwt }).env).toMatchObject({ SERVICENOW_AUTH_MODE: 'external-oauth', ...jwt })
  })
})
