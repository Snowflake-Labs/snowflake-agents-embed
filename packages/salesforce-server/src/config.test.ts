import { describe, it, expect } from 'vitest'
import { parseConfig, parseAdminCeiling } from './config.js'

const SECRET = 's'.repeat(32)
const base = { SALESFORCE_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev', SALESFORCE_SHARED_SECRET: SECRET }

describe('parseConfig', () => {
  it('requires SALESFORCE_AUTH_MODE and a valid value', () => {
    expect(() => parseConfig({ SNOWFLAKE_ACCOUNT: 'dev' })).toThrow('SALESFORCE_AUTH_MODE')
    expect(() => parseConfig({ SALESFORCE_AUTH_MODE: 'bogus', SNOWFLAKE_ACCOUNT: 'dev' })).toThrow(/Invalid SALESFORCE_AUTH_MODE/)
  })

  it('requires SNOWFLAKE_ACCOUNT', () => {
    expect(() => parseConfig({ SALESFORCE_AUTH_MODE: 'local-pat' })).toThrow('SNOWFLAKE_ACCOUNT')
  })

  it('accepts external-oauth without a shared secret', () => {
    const c = parseConfig({ SALESFORCE_AUTH_MODE: 'external-oauth', SNOWFLAKE_ACCOUNT: 'dev' })
    expect(c.authMode).toBe('external-oauth')
    expect(c.hostPublicConfig).toMatchObject({ authMode: 'external-oauth', allowWriteback: false })
  })

  it('requires a 32+ char shared secret for pat and keypair-service', () => {
    expect(() => parseConfig({ ...base, SALESFORCE_SHARED_SECRET: 'short' })).toThrow(/SALESFORCE_SHARED_SECRET/)
    expect(parseConfig(base).sharedSecret).toBe(SECRET)
  })

  it('keypair-service needs the admin opt-in, user and key', () => {
    const kp = { ...base, SALESFORCE_AUTH_MODE: 'keypair-service' }
    expect(() => parseConfig(kp)).toThrow(/SALESFORCE_ALLOW_KEYPAIR/)
    expect(() => parseConfig({ ...kp, SALESFORCE_ALLOW_KEYPAIR: '1' })).toThrow('SNOWFLAKE_USER')
    const c = parseConfig({ ...kp, SALESFORCE_ALLOW_KEYPAIR: '1', SNOWFLAKE_USER: 'svc', SNOWFLAKE_PRIVATE_KEY: 'pem' })
    expect(c.keypair).toEqual({ user: 'svc', privateKeyPem: 'pem' })
  })

  it('refuses local-pat in production', () => {
    expect(() => parseConfig({ SALESFORCE_AUTH_MODE: 'local-pat', SNOWFLAKE_ACCOUNT: 'dev', NODE_ENV: 'production' })).toThrow()
  })

  it('requires a shared secret whenever a service PAT is present outside local-pat', () => {
    expect(() => parseConfig({ SALESFORCE_AUTH_MODE: 'external-oauth', SNOWFLAKE_ACCOUNT: 'dev', SNOWFLAKE_PAT: 'p' })).toThrow(/SALESFORCE_SHARED_SECRET/)
  })

  it('parses ALLOWED_ORIGIN as https origins only', () => {
    expect(parseConfig({ ...base, ALLOWED_ORIGIN: 'https://org--c.vf.force.com' }).allowedOrigins).toEqual(['https://org--c.vf.force.com'])
    expect(() => parseConfig({ ...base, ALLOWED_ORIGIN: 'http://x.example' })).toThrow()
  })
})

describe('parseAdminCeiling', () => {
  it('is default-deny for write-back', () => {
    expect(parseAdminCeiling({})).toEqual({ allowRecordContext: true, allowWriteback: false, writebackKinds: [] })
  })

  it('allows listed kinds only when write-back is on, dropping unknown kinds', () => {
    const c = parseAdminCeiling({ SALESFORCE_ALLOW_WRITEBACK: '1', SALESFORCE_WRITEBACK_KINDS: 'navigateToRecord, bogus ,updateField' })
    expect(c.writebackKinds).toEqual(['navigateToRecord', 'updateField'])
    expect(parseAdminCeiling({ SALESFORCE_WRITEBACK_KINDS: 'updateField' }).writebackKinds).toEqual([])
  })

  it('all kinds when on and unspecified', () => {
    expect(parseAdminCeiling({ SALESFORCE_ALLOW_WRITEBACK: 'true' }).writebackKinds).toHaveLength(5)
  })

  it('JSON ceiling wins and still gates kinds on allowWriteback', () => {
    const on = parseAdminCeiling({ SALESFORCE_ADMIN_CEILING: '{"allowWriteback":true,"writebackKinds":["openUrl","x"]}', SALESFORCE_ALLOW_WRITEBACK: '0' })
    expect(on).toEqual({ allowRecordContext: true, allowWriteback: true, writebackKinds: ['openUrl'] })
    const off = parseAdminCeiling({ SALESFORCE_ADMIN_CEILING: '{"allowWriteback":false,"writebackKinds":["openUrl"],"allowRecordContext":false}' })
    expect(off).toEqual({ allowRecordContext: false, allowWriteback: false, writebackKinds: [] })
  })

  it('falls back to env vars on invalid JSON', () => {
    expect(parseAdminCeiling({ SALESFORCE_ADMIN_CEILING: '{nope', SALESFORCE_ALLOW_WRITEBACK: '1' }).allowWriteback).toBe(true)
  })

  it('can disable record context', () => {
    expect(parseAdminCeiling({ SALESFORCE_ALLOW_RECORD_CONTEXT: 'false' }).allowRecordContext).toBe(false)
  })
})
