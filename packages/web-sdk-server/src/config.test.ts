// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect } from 'vitest'
import { parseConfig, parseActionCeiling } from './config.js'

const SECRET = 's'.repeat(32)
const base = { WEB_SDK_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev', WEB_SDK_SHARED_SECRET: SECRET }
const TENANTS = JSON.stringify({ acme: { role: 'ACME_R', agents: ['DB.S.A'] } })

describe('parseConfig', () => {
  it('requires WEB_SDK_AUTH_MODE and a valid value', () => {
    expect(() => parseConfig({ SNOWFLAKE_ACCOUNT: 'dev' })).toThrow('WEB_SDK_AUTH_MODE')
    expect(() => parseConfig({ WEB_SDK_AUTH_MODE: 'bogus', SNOWFLAKE_ACCOUNT: 'dev' })).toThrow(/Invalid WEB_SDK_AUTH_MODE/)
  })

  it('requires SNOWFLAKE_ACCOUNT', () => {
    expect(() => parseConfig({ WEB_SDK_AUTH_MODE: 'local-pat' })).toThrow('SNOWFLAKE_ACCOUNT')
  })

  it.each(['embedder-jwt', 'oidc'])('accepts %s without a shared secret, with per-user history', (mode) => {
    const c = parseConfig({ WEB_SDK_AUTH_MODE: mode, SNOWFLAKE_ACCOUNT: 'dev' })
    expect(c.authMode).toBe(mode)
    expect(c.hostPublicConfig).toEqual({
      authMode: mode, actionCeiling: [], allowWriteback: false, writebackKinds: [], allowPageContext: true, perUserHistory: true,
    })
  })

  it('reports shared history for service modes', () => {
    expect(parseConfig(base).hostPublicConfig).toMatchObject({ perUserHistory: false })
  })

  it('requires a 32+ char shared secret for pat and keypair-service', () => {
    expect(() => parseConfig({ ...base, WEB_SDK_SHARED_SECRET: 'short' })).toThrow(/WEB_SDK_SHARED_SECRET/)
    expect(parseConfig(base).sharedSecret).toBe(SECRET)
  })

  it('requires a shared secret whenever a service PAT is present outside local-pat', () => {
    expect(() => parseConfig({ WEB_SDK_AUTH_MODE: 'embedder-jwt', SNOWFLAKE_ACCOUNT: 'dev', SNOWFLAKE_PAT: 'p' })).toThrow(/WEB_SDK_SHARED_SECRET/)
  })

  it('keypair-service needs the admin opt-in, user and key', () => {
    const kp = { ...base, WEB_SDK_AUTH_MODE: 'keypair-service' }
    expect(() => parseConfig(kp)).toThrow(/WEB_SDK_ALLOW_KEYPAIR/)
    expect(() => parseConfig({ ...kp, WEB_SDK_ALLOW_KEYPAIR: '1' })).toThrow('SNOWFLAKE_USER')
    const c = parseConfig({ ...kp, WEB_SDK_ALLOW_KEYPAIR: 'true', SNOWFLAKE_USER: 'svc', SNOWFLAKE_PRIVATE_KEY: 'pem' })
    expect(c.keypair).toEqual({ user: 'svc', privateKeyPem: 'pem' })
  })

  it('refuses local-pat in production or on a public bind', () => {
    expect(() => parseConfig({ WEB_SDK_AUTH_MODE: 'local-pat', SNOWFLAKE_ACCOUNT: 'dev', NODE_ENV: 'production' })).toThrow()
    expect(() => parseConfig({ WEB_SDK_AUTH_MODE: 'local-pat', SNOWFLAKE_ACCOUNT: 'dev', HOST: '0.0.0.0' })).toThrow()
  })

  it('parses ALLOWED_ORIGIN as https origins only', () => {
    expect(parseConfig({ ...base, ALLOWED_ORIGIN: 'https://agents.example.com' }).allowedOrigins).toEqual(['https://agents.example.com'])
    expect(() => parseConfig({ ...base, ALLOWED_ORIGIN: 'http://x.example' })).toThrow()
  })

  it('parses tenants for per-user modes only', () => {
    const c = parseConfig({ WEB_SDK_AUTH_MODE: 'embedder-jwt', SNOWFLAKE_ACCOUNT: 'dev', WEB_SDK_TENANTS: TENANTS })
    expect(c.tenants).toEqual({ acme: { role: 'ACME_R', agents: [{ fqn: 'DB.S.A', displayName: 'DB.S.A' }] } })
    expect(c.tenantClaim).toBe('tenant')
    expect(() => parseConfig({ ...base, WEB_SDK_TENANTS: TENANTS })).toThrow(/per-user mode/)
  })

  it('validates the tenant claim name', () => {
    const env = { WEB_SDK_AUTH_MODE: 'oidc', SNOWFLAKE_ACCOUNT: 'dev' }
    expect(parseConfig({ ...env, WEB_SDK_TENANT_CLAIM: 'https://x.example/tenant' }).tenantClaim).toBe('https://x.example/tenant')
    expect(() => parseConfig({ ...env, WEB_SDK_TENANT_CLAIM: 'a b' })).toThrow(/WEB_SDK_TENANT_CLAIM/)
  })

  it('exposes the ceiling and page-context switch', () => {
    const c = parseConfig({ ...base, WEB_SDK_ACTION_CEILING: 'setFilter,custom:open-order', WEB_SDK_ALLOW_PAGE_CONTEXT: 'false' })
    expect(c.hostPublicConfig).toMatchObject({
      actionCeiling: ['setFilter', 'custom:open-order'],
      allowWriteback: true,
      writebackKinds: ['setFilter', 'custom:open-order'],
      allowPageContext: false,
    })
  })
})

describe('parseActionCeiling', () => {
  it('is default-deny', () => {
    expect(parseActionCeiling(undefined)).toEqual([])
    expect(parseActionCeiling(' ')).toEqual([])
  })
  it('keeps known and custom kinds, de-duplicated', () => {
    expect(parseActionCeiling('navigate, openUrl,navigate ,custom:x-1')).toEqual(['navigate', 'openUrl', 'custom:x-1'])
  })
  it('fails on an unknown kind', () => {
    expect(() => parseActionCeiling('navigate,updateField')).toThrow(/updateField/)
    expect(() => parseActionCeiling('custom:Bad')).toThrow(/custom:Bad/)
  })
})
