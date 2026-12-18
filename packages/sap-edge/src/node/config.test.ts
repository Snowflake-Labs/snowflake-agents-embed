// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest'
import { loadNodeConfig } from './config'

const base = {
  PUBLIC_ORIGIN: 'https://edge.example',
  SPCS_BASE: 'https://spcs.example',
  SPCS_PAT: 'pat',
  EDGE_SESSION_SECRET: 'k'.repeat(32),
  ALLOWED_ORIGIN: 'https://s4h.sap.example:44300',
  SAP_AUTH_MODE: 'pat',
}
const jwt = {
  SAP_JWT_ISSUERS: JSON.stringify({ 'sap:S4H/100': { keys: [{ kid: 'k1', publicKey: 'pem' }] } }),
  SAP_JWT_AUDIENCE: 'https://edge.example',
  SAP_OAUTH_ISSUER: 'https://edge.example',
  SAP_OAUTH_AUDIENCE: 'https://a.snowflakecomputing.com',
  SAP_OAUTH_ROLE: 'AGENT_ROLE',
  SAP_OAUTH_KEY_ID: 'edge-1',
  SAP_OAUTH_PRIVATE_KEY: 'pem',
}

describe('loadNodeConfig', () => {
  it('applies defaults and passes the Sap env through', () => {
    const c = loadNodeConfig({ ...base, SAP_SHARED_SECRET: 'x', TRUSTED_PROXY_HOPS: '1', OTHER: 'x' })
    expect(c).toMatchObject({ publicOrigin: 'https://edge.example', port: 8080, trustedProxyHops: 1 })
    expect(c.staticDir).toMatch(/sap-edge[/\\]dist$/)
    expect(c.env).toMatchObject({ SAP_AUTH_MODE: 'pat', SAP_SHARED_SECRET: 'x', ALLOWED_ORIGIN: base.ALLOWED_ORIGIN })
    expect(c.env).not.toHaveProperty('OTHER')
    expect(loadNodeConfig({ ...base, SAP_EDGE_STATIC_DIR: '/srv/assets' }).staticDir).toBe('/srv/assets')
  })
  it('lists missing keys and requires a long EDGE_SESSION_SECRET', () => {
    expect(() => loadNodeConfig({})).toThrow('PUBLIC_ORIGIN, SPCS_BASE, SPCS_PAT, EDGE_SESSION_SECRET')
    expect(() => loadNodeConfig({ ...base, EDGE_SESSION_SECRET: 'short' })).toThrow('at least 32')
  })
  it('rejects an unknown mode and an empty instance allowlist', () => {
    expect(() => loadNodeConfig({ ...base, SAP_AUTH_MODE: 'nope' })).toThrow('SAP_AUTH_MODE')
    expect(() => loadNodeConfig({ ...base, ALLOWED_ORIGIN: '*' })).toThrow('ALLOWED_ORIGIN')
    expect(loadNodeConfig({ ...base, ALLOWED_ORIGIN: '', SAP_ALLOW_LOCALHOST_ORIGIN: '1' }).env.SAP_ALLOW_LOCALHOST_ORIGIN).toBe('1')
  })
  it('defaults to external-oauth, which needs the ABAP issuers and the edge issuer', () => {
    const { SAP_AUTH_MODE: _m, ...noMode } = base
    expect(() => loadNodeConfig(noMode)).toThrow('SAP_JWT_ISSUERS')
    expect(() => loadNodeConfig({ ...noMode, ...jwt, SAP_OAUTH_PRIVATE_KEY: '' })).toThrow('SAP_OAUTH_PRIVATE_KEY')
    expect(() => loadNodeConfig({ ...noMode, ...jwt, SAP_JWT_ISSUERS: '{}' })).toThrow('SAP_JWT_ISSUERS must be')
    expect(() => loadNodeConfig({ ...noMode, ...jwt, SAP_USER_MAP: 'nope' })).toThrow('SAP_USER_MAP')
    expect(loadNodeConfig({ ...noMode, ...jwt }).env).toMatchObject({ SAP_AUTH_MODE: 'external-oauth', ...jwt })
  })
  it('no longer accepts the Snowflake OAuth popup mode', () => {
    expect(() => loadNodeConfig({ ...base, SAP_AUTH_MODE: 'snowflake-oauth' })).toThrow('SAP_AUTH_MODE')
  })
})
