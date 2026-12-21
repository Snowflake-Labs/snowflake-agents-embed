// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest'
import { loadNodeConfig } from './config'

const base = {
  PUBLIC_ORIGIN: 'https://edge.example',
  SPCS_BASE: 'https://spcs.example',
  SPCS_PAT: 'pat',
  JIRA_SHARED_SECRET: 'x'.repeat(32),
  EDGE_SESSION_SECRET: 'k'.repeat(32),
}

describe('loadNodeConfig', () => {
  it('applies defaults and passes only the Jira env through', () => {
    const c = loadNodeConfig({ ...base, ALLOWED_ORIGIN: 'https://a.cdn.prod.atlassian-dev.net', JIRA_FORGE_APP_ARI: 'ari:x', TRUSTED_PROXY_HOPS: '2', UNRELATED: 'no' })
    expect(c).toMatchObject({ publicOrigin: 'https://edge.example', port: 8080, trustedProxyHops: 2 })
    expect(c.env).toMatchObject({ ALLOWED_ORIGIN: 'https://a.cdn.prod.atlassian-dev.net', JIRA_FORGE_APP_ARI: 'ari:x', JIRA_AUTH_MODE: 'external-oauth' })
    expect(c.env).not.toHaveProperty('UNRELATED')
  })
  it('lists missing keys and requires a long EDGE_SESSION_SECRET', () => {
    expect(() => loadNodeConfig({})).toThrow('PUBLIC_ORIGIN, SPCS_BASE, SPCS_PAT, JIRA_SHARED_SECRET')
    expect(() => loadNodeConfig({ ...base, EDGE_SESSION_SECRET: '' })).toThrow('EDGE_SESSION_SECRET')
    expect(() => loadNodeConfig({ ...base, EDGE_SESSION_SECRET: 'short' })).toThrow('at least 32')
  })
  it('rejects an unknown auth or portal mode and the test FIT issuer in production', () => {
    expect(() => loadNodeConfig({ ...base, JIRA_PORTAL_AUTH_MODE: 'pat' })).toThrow('JIRA_PORTAL_AUTH_MODE')
    expect(() => loadNodeConfig({ ...base, JIRA_AUTH_MODE: 'nope' })).toThrow('JIRA_AUTH_MODE')
    expect(() => loadNodeConfig({ ...base, JIRA_ALLOW_TEST_FIT_ISSUER: '1', NODE_ENV: 'production' })).toThrow('refused')
  })
})
