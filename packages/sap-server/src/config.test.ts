import { describe, it, expect } from 'vitest'
import { parseConfig, parseAdminCeiling, WRITEBACK_KINDS } from './config.js'

const SECRET = 's'.repeat(32)
const base = { SAP_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev', SAP_SHARED_SECRET: SECRET }

describe('parseConfig', () => {
  it('requires SAP_AUTH_MODE and a valid value', () => {
    expect(() => parseConfig({ SNOWFLAKE_ACCOUNT: 'dev' })).toThrow('SAP_AUTH_MODE')
    expect(() => parseConfig({ SAP_AUTH_MODE: 'bogus', SNOWFLAKE_ACCOUNT: 'dev' })).toThrow(/Invalid SAP_AUTH_MODE/)
  })

  it('requires SNOWFLAKE_ACCOUNT', () => {
    expect(() => parseConfig({ SAP_AUTH_MODE: 'local-pat' })).toThrow('SNOWFLAKE_ACCOUNT')
  })

  it('accepts external-oauth without a shared secret and reports per-user history', () => {
    const c = parseConfig({ SAP_AUTH_MODE: 'external-oauth', SNOWFLAKE_ACCOUNT: 'dev' })
    expect(c.authMode).toBe('external-oauth')
    expect(c.hostPublicConfig).toMatchObject({ authMode: 'external-oauth', allowWriteback: false, perUserHistory: true })
  })

  it('has no Snowflake OAuth popup mode', () => {
    expect(() => parseConfig({ SAP_AUTH_MODE: 'snowflake-oauth', SNOWFLAKE_ACCOUNT: 'dev' })).toThrow(/Invalid SAP_AUTH_MODE/)
  })

  it('service modes report no per-user history', () => {
    expect(parseConfig(base).hostPublicConfig).toMatchObject({ authMode: 'pat', perUserHistory: false })
  })

  it('requires a 32+ char shared secret for pat and keypair-service', () => {
    expect(() => parseConfig({ ...base, SAP_SHARED_SECRET: 'short' })).toThrow(/SAP_SHARED_SECRET/)
    expect(parseConfig(base).sharedSecret).toBe(SECRET)
  })

  it('keypair-service needs the admin opt-in, user and key', () => {
    const kp = { ...base, SAP_AUTH_MODE: 'keypair-service' }
    expect(() => parseConfig(kp)).toThrow(/SAP_ALLOW_KEYPAIR/)
    expect(() => parseConfig({ ...kp, SAP_ALLOW_KEYPAIR: '1' })).toThrow('SNOWFLAKE_USER')
    const c = parseConfig({ ...kp, SAP_ALLOW_KEYPAIR: '1', SNOWFLAKE_USER: 'svc', SNOWFLAKE_PRIVATE_KEY: 'pem' })
    expect(c.keypair).toEqual({ user: 'svc', privateKeyPem: 'pem' })
  })

  it('refuses local-pat in production', () => {
    expect(() => parseConfig({ SAP_AUTH_MODE: 'local-pat', SNOWFLAKE_ACCOUNT: 'dev', NODE_ENV: 'production' })).toThrow()
  })

  it('requires a shared secret whenever a service PAT is present outside local-pat', () => {
    expect(() => parseConfig({ SAP_AUTH_MODE: 'external-oauth', SNOWFLAKE_ACCOUNT: 'dev', SNOWFLAKE_PAT: 'p' })).toThrow(/SAP_SHARED_SECRET/)
  })

  it('parses ALLOWED_ORIGIN as https origins only', () => {
    expect(parseConfig({ ...base, ALLOWED_ORIGIN: 'https://s4h.sap.example:44300' }).allowedOrigins).toEqual(['https://s4h.sap.example:44300'])
    expect(() => parseConfig({ ...base, ALLOWED_ORIGIN: 'http://x.example' })).toThrow()
  })
})

describe('parseAdminCeiling', () => {
  it('is default-deny for write-back', () => {
    expect(parseAdminCeiling({})).toEqual({ allowRecordContext: true, allowWriteback: false, writebackKinds: [] })
  })

  it('allows listed kinds only when write-back is on, dropping unknown kinds', () => {
    const c = parseAdminCeiling({ SAP_ALLOW_WRITEBACK: '1', SAP_WRITEBACK_KINDS: 'openApp, bogus ,addNote' })
    expect(c.writebackKinds).toEqual(['openApp', 'addNote'])
    expect(parseAdminCeiling({ SAP_WRITEBACK_KINDS: 'updateField' }).writebackKinds).toEqual([])
  })

  it('all kinds when on and unspecified', () => {
    expect(parseAdminCeiling({ SAP_ALLOW_WRITEBACK: 'true' }).writebackKinds).toEqual([...WRITEBACK_KINDS])
  })

  it('can disable record context', () => {
    expect(parseAdminCeiling({ SAP_ALLOW_RECORD_CONTEXT: 'false' }).allowRecordContext).toBe(false)
  })
})
