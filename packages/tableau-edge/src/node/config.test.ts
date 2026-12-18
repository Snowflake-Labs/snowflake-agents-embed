import { describe, expect, it } from 'vitest'
import { loadNodeConfig } from './config'

const base = { PUBLIC_ORIGIN: 'https://edge.example', SPCS_BASE: 'https://spcs.example', SPCS_PAT: 'pat' }

describe('loadNodeConfig', () => {
  it('applies defaults and normalizes the origin', () => {
    const c = loadNodeConfig({ ...base, PUBLIC_ORIGIN: 'https://edge.example/' })
    expect(c).toMatchObject({ publicOrigin: 'https://edge.example', port: 8080, host: '0.0.0.0', trustedProxyHops: 0, distRoot: '/app/dist' })
  })
  it('lists every missing required key', () => {
    expect(() => loadNodeConfig({})).toThrow('PUBLIC_ORIGIN, SPCS_BASE, SPCS_PAT')
  })
  it('rejects non-origin and insecure PUBLIC_ORIGIN', () => {
    expect(() => loadNodeConfig({ ...base, PUBLIC_ORIGIN: 'not a url' })).toThrow('absolute URL')
    expect(() => loadNodeConfig({ ...base, PUBLIC_ORIGIN: 'http://edge.example' })).toThrow('https')
    expect(() => loadNodeConfig({ ...base, PUBLIC_ORIGIN: 'https://edge.example/x' })).toThrow('origin only')
    expect(() => loadNodeConfig({ ...base, PUBLIC_ORIGIN: 'https://u:p@edge.example' })).toThrow('origin only')
  })
  it('allows http only for localhost', () => {
    expect(loadNodeConfig({ ...base, PUBLIC_ORIGIN: 'http://localhost:8080' }).publicOrigin).toBe('http://localhost:8080')
  })
  it('rejects bad TRUSTED_PROXY_HOPS and PORT instead of silently disabling XFF', () => {
    expect(() => loadNodeConfig({ ...base, TRUSTED_PROXY_HOPS: 'abc' })).toThrow('TRUSTED_PROXY_HOPS')
    expect(() => loadNodeConfig({ ...base, TRUSTED_PROXY_HOPS: '-1' })).toThrow('TRUSTED_PROXY_HOPS')
    expect(() => loadNodeConfig({ ...base, TRUSTED_PROXY_HOPS: '11' })).toThrow('TRUSTED_PROXY_HOPS')
    expect(() => loadNodeConfig({ ...base, PORT: '0' })).toThrow('PORT')
  })
  it('passes the Tableau env through', () => {
    const c = loadNodeConfig({ ...base, ALLOWED_ORIGIN: 'https://t.example', TABLEAU_AUTH_MODE: 'local-pat', TABLEAU_SHARED_SECRET: 's', TRUSTED_PROXY_HOPS: '2' })
    expect(c.env).toMatchObject({ ALLOWED_ORIGIN: 'https://t.example', TABLEAU_AUTH_MODE: 'local-pat', TABLEAU_SHARED_SECRET: 's' })
    expect(c.trustedProxyHops).toBe(2)
  })
  it('validates the edge session settings', () => {
    const secret = 'k'.repeat(32)
    expect(loadNodeConfig(base).env.TABLEAU_EDGE_SESSION).toBe('optional')
    const c = loadNodeConfig({ ...base, EDGE_SESSION_SECRET: secret, TABLEAU_EDGE_SESSION: 'required' })
    expect(c.env).toMatchObject({ EDGE_SESSION_SECRET: secret, TABLEAU_EDGE_SESSION: 'required' })
    expect(() => loadNodeConfig({ ...base, TABLEAU_EDGE_SESSION: 'required' })).toThrow('needs EDGE_SESSION_SECRET')
    expect(() => loadNodeConfig({ ...base, TABLEAU_EDGE_SESSION: 'yes' })).toThrow('optional or required')
    expect(() => loadNodeConfig({ ...base, EDGE_SESSION_SECRET: 'short' })).toThrow('at least 32')
  })
})
