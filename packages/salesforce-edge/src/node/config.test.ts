import { describe, expect, it } from 'vitest'
import { loadNodeConfig } from './config'

const base = { PUBLIC_ORIGIN: 'https://edge.example', SPCS_BASE: 'https://spcs.example', SPCS_PAT: 'pat', EDGE_SESSION_SECRET: 'k'.repeat(32) }

describe('loadNodeConfig', () => {
  it('applies defaults and passes the Salesforce env through', () => {
    const c = loadNodeConfig({ ...base, ALLOWED_ORIGIN: 'https://a--c.vf.force.com', SALESFORCE_AUTH_MODE: 'pat', SALESFORCE_SHARED_SECRET: 's', TRUSTED_PROXY_HOPS: '2' })
    expect(c).toMatchObject({ publicOrigin: 'https://edge.example', port: 8080, trustedProxyHops: 2 })
    expect(c.env).toMatchObject({ ALLOWED_ORIGIN: 'https://a--c.vf.force.com', SALESFORCE_AUTH_MODE: 'pat', SALESFORCE_SHARED_SECRET: 's' })
    expect(loadNodeConfig(base).env.SALESFORCE_AUTH_MODE).toBe('external-oauth')
  })
  it('lists missing keys and requires a long EDGE_SESSION_SECRET', () => {
    expect(() => loadNodeConfig({})).toThrow('PUBLIC_ORIGIN, SPCS_BASE, SPCS_PAT')
    expect(() => loadNodeConfig({ ...base, EDGE_SESSION_SECRET: '' })).toThrow('EDGE_SESSION_SECRET')
    expect(() => loadNodeConfig({ ...base, EDGE_SESSION_SECRET: 'short' })).toThrow('at least 32')
  })
  it('rejects an unknown auth mode', () => {
    expect(() => loadNodeConfig({ ...base, SALESFORCE_AUTH_MODE: 'nope' })).toThrow('SALESFORCE_AUTH_MODE')
  })
})
