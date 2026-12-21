import { describe, it, expect } from 'vitest'
import { parseConfig } from './config.js'

const base = { SNOWFLAKE_ACCOUNT: 'dev' }

describe('parseConfig', () => {
  it('requires POWERBI_AUTH_MODE', () => {
    expect(() => parseConfig(base)).toThrow('POWERBI_AUTH_MODE')
  })

  it('requires SNOWFLAKE_ACCOUNT', () => {
    expect(() => parseConfig({ POWERBI_AUTH_MODE: 'pat' })).toThrow('SNOWFLAKE_ACCOUNT')
  })

  it('rejects an unknown mode', () => {
    expect(() => parseConfig({ ...base, POWERBI_AUTH_MODE: 'bogus' })).toThrow(/Invalid POWERBI_AUTH_MODE/)
  })

  it.each(['entra-sso', 'pat', 'local-pat'])('accepts %s', (m) => {
    expect(parseConfig({ ...base, POWERBI_AUTH_MODE: m }).authMode).toBe(m)
  })

  it('blocks PAT modes in production unless ALLOW_INSECURE_AUTH_MODE=1', () => {
    for (const m of ['pat', 'local-pat']) {
      expect(() => parseConfig({ ...base, POWERBI_AUTH_MODE: m, NODE_ENV: 'production' })).toThrow(/production/)
      expect(parseConfig({ ...base, POWERBI_AUTH_MODE: m, NODE_ENV: 'production', ALLOW_INSECURE_AUTH_MODE: '1' }).authMode).toBe(m)
    }
    expect(parseConfig({ ...base, POWERBI_AUTH_MODE: 'entra-sso', NODE_ENV: 'production' }).host).toBe('0.0.0.0')
  })

  it('binds loopback outside production', () => {
    expect(parseConfig({ ...base, POWERBI_AUTH_MODE: 'pat' }).host).toBe('127.0.0.1')
  })

  describe('admin ceiling', () => {
    const env = { ...base, POWERBI_AUTH_MODE: 'entra-sso' }

    it('defaults to summary data on, write-back off', () => {
      const c = parseConfig(env)
      expect(c.adminCeiling).toMatchObject({ allowSummaryData: true, maxSummaryRows: 500, allowWriteback: false })
      expect(c.hostPublicConfig).toEqual(c.adminCeiling)
    })

    it('reads individual vars and drops unknown kinds', () => {
      const c = parseConfig({
        ...env,
        POWERBI_ALLOW_SUMMARY_DATA: 'false',
        POWERBI_MAX_SUMMARY_ROWS: '99999',
        POWERBI_ALLOW_WRITEBACK: '1',
        POWERBI_WRITEBACK_KINDS: 'applyFilter, openUrl, nope',
      })
      expect(c.adminCeiling).toEqual({
        allowSummaryData: false, maxSummaryRows: 10_000, allowWriteback: true, writebackKinds: ['applyFilter', 'openUrl'],
      })
    })

    it('prefers POWERBI_ADMIN_CEILING JSON', () => {
      const c = parseConfig({
        ...env,
        POWERBI_ALLOW_WRITEBACK: 'true',
        POWERBI_ADMIN_CEILING: JSON.stringify({ allowWriteback: false, maxSummaryRows: 20, writebackKinds: ['selectMarks', 'x'] }),
      })
      expect(c.adminCeiling).toEqual({
        allowSummaryData: true, maxSummaryRows: 20, allowWriteback: false, writebackKinds: ['selectMarks'],
      })
    })

    it('falls back to individual vars on invalid JSON', () => {
      const c = parseConfig({ ...env, POWERBI_ADMIN_CEILING: '{oops', POWERBI_ALLOW_WRITEBACK: '1' })
      expect(c.adminCeiling.allowWriteback).toBe(true)
    })
  })
})
