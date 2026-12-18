import { describe, it, expect } from 'vitest'
import { parseConfig, parseAdminCeiling, WRITEBACK_KINDS } from './config.js'

const SECRET = 's'.repeat(32)
const base = { SERVICENOW_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev', SERVICENOW_SHARED_SECRET: SECRET }
const OAUTH = { OAUTH_CLIENT_ID: 'cid', OAUTH_CLIENT_SECRET: 'sec', OAUTH_REDIRECT_URI: 'https://edge.example/oauth/callback' }

describe('parseConfig', () => {
  it('requires SERVICENOW_AUTH_MODE and a valid value', () => {
    expect(() => parseConfig({ SNOWFLAKE_ACCOUNT: 'dev' })).toThrow('SERVICENOW_AUTH_MODE')
    expect(() => parseConfig({ SERVICENOW_AUTH_MODE: 'bogus', SNOWFLAKE_ACCOUNT: 'dev' })).toThrow(/Invalid SERVICENOW_AUTH_MODE/)
  })

  it('requires SNOWFLAKE_ACCOUNT', () => {
    expect(() => parseConfig({ SERVICENOW_AUTH_MODE: 'local-pat' })).toThrow('SNOWFLAKE_ACCOUNT')
  })

  it('accepts external-oauth without a shared secret and reports per-user history', () => {
    const c = parseConfig({ SERVICENOW_AUTH_MODE: 'external-oauth', SNOWFLAKE_ACCOUNT: 'dev' })
    expect(c.authMode).toBe('external-oauth')
    expect(c.oauth).toBeUndefined()
    expect(c.hostPublicConfig).toMatchObject({ authMode: 'external-oauth', allowWriteback: false, perUserHistory: true })
  })

  it('snowflake-oauth needs the Snowflake OAuth client', () => {
    expect(() => parseConfig({ SERVICENOW_AUTH_MODE: 'snowflake-oauth', SNOWFLAKE_ACCOUNT: 'dev' })).toThrow('OAUTH_CLIENT_ID')
    const c = parseConfig({ SERVICENOW_AUTH_MODE: 'snowflake-oauth', SNOWFLAKE_ACCOUNT: 'dev', ...OAUTH })
    expect(c.oauth).toMatchObject({ clientId: 'cid', redirectUri: OAUTH.OAUTH_REDIRECT_URI })
    expect(c.hostPublicConfig).toMatchObject({ perUserHistory: true })
  })

  it('service modes report no per-user history', () => {
    expect(parseConfig(base).hostPublicConfig).toMatchObject({ authMode: 'pat', perUserHistory: false })
  })

  it('requires a 32+ char shared secret for pat and keypair-service', () => {
    expect(() => parseConfig({ ...base, SERVICENOW_SHARED_SECRET: 'short' })).toThrow(/SERVICENOW_SHARED_SECRET/)
    expect(parseConfig(base).sharedSecret).toBe(SECRET)
  })

  it('keypair-service needs the admin opt-in, user and key', () => {
    const kp = { ...base, SERVICENOW_AUTH_MODE: 'keypair-service' }
    expect(() => parseConfig(kp)).toThrow(/SERVICENOW_ALLOW_KEYPAIR/)
    expect(() => parseConfig({ ...kp, SERVICENOW_ALLOW_KEYPAIR: '1' })).toThrow('SNOWFLAKE_USER')
    const c = parseConfig({ ...kp, SERVICENOW_ALLOW_KEYPAIR: '1', SNOWFLAKE_USER: 'svc', SNOWFLAKE_PRIVATE_KEY: 'pem' })
    expect(c.keypair).toEqual({ user: 'svc', privateKeyPem: 'pem' })
  })

  it('refuses local-pat in production', () => {
    expect(() => parseConfig({ SERVICENOW_AUTH_MODE: 'local-pat', SNOWFLAKE_ACCOUNT: 'dev', NODE_ENV: 'production' })).toThrow()
  })

  it('requires a shared secret whenever a service PAT is present outside local-pat', () => {
    expect(() => parseConfig({ SERVICENOW_AUTH_MODE: 'external-oauth', SNOWFLAKE_ACCOUNT: 'dev', SNOWFLAKE_PAT: 'p' })).toThrow(/SERVICENOW_SHARED_SECRET/)
  })

  it('parses ALLOWED_ORIGIN as https origins only', () => {
    expect(parseConfig({ ...base, ALLOWED_ORIGIN: 'https://dev1.service-now.com' }).allowedOrigins).toEqual(['https://dev1.service-now.com'])
    expect(() => parseConfig({ ...base, ALLOWED_ORIGIN: 'http://x.example' })).toThrow()
  })
})

describe('parseAdminCeiling', () => {
  it('is default-deny for write-back', () => {
    expect(parseAdminCeiling({})).toEqual({ allowRecordContext: true, allowWriteback: false, writebackKinds: [] })
  })

  it('allows listed kinds only when write-back is on, dropping unknown kinds', () => {
    const c = parseAdminCeiling({ SERVICENOW_ALLOW_WRITEBACK: '1', SERVICENOW_WRITEBACK_KINDS: 'openRecord, bogus ,addWorkNote' })
    expect(c.writebackKinds).toEqual(['openRecord', 'addWorkNote'])
    expect(parseAdminCeiling({ SERVICENOW_WRITEBACK_KINDS: 'updateField' }).writebackKinds).toEqual([])
  })

  it('all kinds when on and unspecified', () => {
    expect(parseAdminCeiling({ SERVICENOW_ALLOW_WRITEBACK: 'true' }).writebackKinds).toEqual([...WRITEBACK_KINDS])
  })

  it('can disable record context', () => {
    expect(parseAdminCeiling({ SERVICENOW_ALLOW_RECORD_CONTEXT: 'false' }).allowRecordContext).toBe(false)
  })
})
