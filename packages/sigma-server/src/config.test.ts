import { describe, it, expect } from 'vitest'
import { parseConfig } from './config.js'

describe('parseConfig', () => {
  it('throws when SIGMA_AUTH_MODE is unset', () => {
    expect(() => parseConfig({ SNOWFLAKE_ACCOUNT: 'dev' })).toThrow('SIGMA_AUTH_MODE')
  })

  it('throws on missing SNOWFLAKE_ACCOUNT even with a valid auth mode', () => {
    expect(() => parseConfig({ SIGMA_AUTH_MODE: 'pat' })).toThrow('SNOWFLAKE_ACCOUNT')
  })

  it('rejects an unrecognized auth mode', () => {
    expect(() => parseConfig({ SIGMA_AUTH_MODE: 'bogus', SNOWFLAKE_ACCOUNT: 'dev' })).toThrow(/SIGMA_AUTH_MODE/)
  })

  it('accepts pat and snowflake-oauth', () => {
    expect(parseConfig({ SIGMA_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev' }).authMode).toBe('pat')
    expect(parseConfig({
      SIGMA_AUTH_MODE: 'snowflake-oauth', SNOWFLAKE_ACCOUNT: 'dev',
      OAUTH_CLIENT_ID: 'client-1', OAUTH_CLIENT_PRIVATE_KEY: 'pem', OAUTH_REDIRECT_URI: 'https://x/oauth/callback',
    }).authMode).toBe('snowflake-oauth')
  })

  it('requires OAUTH_CLIENT_ID/OAUTH_CLIENT_PRIVATE_KEY/OAUTH_REDIRECT_URI in snowflake-oauth mode', () => {
    expect(() => parseConfig({ SIGMA_AUTH_MODE: 'snowflake-oauth', SNOWFLAKE_ACCOUNT: 'dev' }))
      .toThrow('OAUTH_CLIENT_ID')
  })

  it('parses an optional OAUTH_ROLE and rejects unsafe values', () => {
    const base = {
      SIGMA_AUTH_MODE: 'snowflake-oauth', SNOWFLAKE_ACCOUNT: 'dev',
      OAUTH_CLIENT_ID: 'c', OAUTH_CLIENT_PRIVATE_KEY: 'pem', OAUTH_REDIRECT_URI: 'https://x/oauth/callback',
    }
    expect(parseConfig(base).oauth?.role).toBeUndefined()
    expect(parseConfig({ ...base, OAUTH_ROLE: ' AGENT_ROLE ' }).oauth?.role).toBe('AGENT_ROLE')
    expect(() => parseConfig({ ...base, OAUTH_ROLE: 'A B session:role-any' })).toThrow(/OAUTH_ROLE/)
  })

  it('populates config.oauth only in snowflake-oauth mode', () => {
    const pat = parseConfig({ SIGMA_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev' })
    expect(pat.oauth).toBeUndefined()
    const oauth = parseConfig({
      SIGMA_AUTH_MODE: 'snowflake-oauth', SNOWFLAKE_ACCOUNT: 'dev',
      OAUTH_CLIENT_ID: 'client-1', OAUTH_CLIENT_PRIVATE_KEY: 'pem', OAUTH_REDIRECT_URI: 'https://x/oauth/callback',
    })
    expect(oauth.oauth).toEqual({ clientId: 'client-1', privateKeyPem: 'pem', redirectUri: 'https://x/oauth/callback' })
  })

  it('leaves serviceToken and sigmaSharedSecret undefined unless set', () => {
    const cfg = parseConfig({ SIGMA_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev' })
    expect(cfg.serviceToken).toBeUndefined()
    expect(cfg.sigmaSharedSecret).toBeUndefined()
  })

  it('picks up serviceToken from SNOWFLAKE_PAT and sigmaSharedSecret from SIGMA_SHARED_SECRET', () => {
    const secret = 'x'.repeat(32)
    const cfg = parseConfig({
      SIGMA_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev', SNOWFLAKE_PAT: 'pat-value', SIGMA_SHARED_SECRET: secret,
    })
    expect(cfg.serviceToken).toBe('pat-value')
    expect(cfg.sigmaSharedSecret).toBe(secret)
  })

  it('refuses to start when SNOWFLAKE_PAT is set without a 32-char shared secret', () => {
    expect(() => parseConfig({
      SIGMA_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev', SNOWFLAKE_PAT: 'pat-value',
    })).toThrow(/SIGMA_SHARED_SECRET/)
    expect(() => parseConfig({
      SIGMA_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev', SNOWFLAKE_PAT: 'pat-value', SIGMA_SHARED_SECRET: 'too-short',
    })).toThrow(/SIGMA_SHARED_SECRET/)
  })

  it('defaults allowServiceTokenFallback to false and accepts true/1', () => {
    expect(parseConfig({ SIGMA_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev' }).allowServiceTokenFallback).toBe(false)
    expect(parseConfig({
      SIGMA_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev', SIGMA_ALLOW_PAT_FALLBACK: 'true',
    }).allowServiceTokenFallback).toBe(true)
    expect(parseConfig({
      SIGMA_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev', SIGMA_ALLOW_PAT_FALLBACK: '1',
    }).allowServiceTokenFallback).toBe(true)
  })

  it('accepts local-pat as an alias of pat', () => {
    expect(parseConfig({ SIGMA_AUTH_MODE: 'local-pat', SNOWFLAKE_ACCOUNT: 'dev' }).authMode).toBe('local-pat')
  })

  it('refuses keypair-service without SIGMA_ALLOW_KEYPAIR', () => {
    expect(() => parseConfig({
      SIGMA_AUTH_MODE: 'keypair-service', SNOWFLAKE_ACCOUNT: 'dev',
      SNOWFLAKE_USER: 'svc', SNOWFLAKE_PRIVATE_KEY: 'pem',
    })).toThrow(/SIGMA_ALLOW_KEYPAIR/)
  })

  it('accepts keypair-service with the opt-in flag', () => {
    const cfg = parseConfig({
      SIGMA_AUTH_MODE: 'keypair-service', SNOWFLAKE_ACCOUNT: 'dev',
      SIGMA_ALLOW_KEYPAIR: '1', SNOWFLAKE_USER: 'svc', SNOWFLAKE_PRIVATE_KEY: 'pem',
      SIGMA_SHARED_SECRET: 's'.repeat(32),
    })
    expect(cfg.authMode).toBe('keypair-service')
    expect(cfg.keypair).toEqual({ user: 'svc', privateKeyPem: 'pem' })
  })

  it('refuses keypair-service without a 32+ char SIGMA_SHARED_SECRET', () => {
    expect(() => parseConfig({
      SIGMA_AUTH_MODE: 'keypair-service', SNOWFLAKE_ACCOUNT: 'dev',
      SIGMA_ALLOW_KEYPAIR: '1', SNOWFLAKE_USER: 'svc', SNOWFLAKE_PRIVATE_KEY: 'pem',
    })).toThrow(/SIGMA_SHARED_SECRET/)
  })

  it('refuses pat modes on a non-loopback bind unless ALLOW_INSECURE_AUTH_MODE=1', () => {
    const env = { SIGMA_AUTH_MODE: 'local-pat', SNOWFLAKE_ACCOUNT: 'dev', HOST: '0.0.0.0' }
    expect(() => parseConfig(env)).toThrow(/cannot bind/)
    expect(parseConfig({ ...env, ALLOW_INSECURE_AUTH_MODE: '1' }).host).toBe('0.0.0.0')
  })

  it('validates ALLOWED_ORIGIN as bare https origins', () => {
    const env = { SIGMA_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev' }
    expect(parseConfig({ ...env, ALLOWED_ORIGIN: 'https://a.example, https://b.example/' }).allowedOrigins)
      .toEqual(['https://a.example', 'https://b.example'])
    expect(() => parseConfig({ ...env, ALLOWED_ORIGIN: 'http://a.example' })).toThrow(/bare https/)
    expect(() => parseConfig({ ...env, ALLOWED_ORIGIN: 'https://a.example/path' })).toThrow(/bare https/)
  })

  it('refuses pat in NODE_ENV=production without ALLOW_INSECURE_AUTH_MODE', () => {
    expect(() => parseConfig({
      SIGMA_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev', NODE_ENV: 'production',
    })).toThrow(/NODE_ENV=production/)
  })

  it('refuses local-pat in NODE_ENV=production, and only ALLOW_INSECURE_AUTH_MODE=1 overrides it', () => {
    const env = { SIGMA_AUTH_MODE: 'local-pat', SNOWFLAKE_ACCOUNT: 'dev', NODE_ENV: 'production', HOST: '127.0.0.1' }
    expect(() => parseConfig(env)).toThrow(/NODE_ENV=production/)
    for (const flag of [{ SIGMA_ALLOW_INSECURE_AUTH: '1' }, { ALLOW_INSECURE_AUTH_MODE: 'true' }, { ALLOW_INSECURE_AUTH_MODE: 'yes' }]) {
      expect(() => parseConfig({ ...env, ...flag }), JSON.stringify(flag)).toThrow(/NODE_ENV=production/)
    }
    expect(parseConfig({ ...env, ALLOW_INSECURE_AUTH_MODE: '1' }).authMode).toBe('local-pat')
  })

  it('binds pat modes to loopback by default and refuses a wildcard bind', () => {
    expect(parseConfig({ SIGMA_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev' }).host).toBe('127.0.0.1')
    expect(() => parseConfig({ SIGMA_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev', HOST: '::' })).toThrow(/cannot bind/)
  })

  it('exposes the admin ceiling on hostPublicConfig', () => {
    const cfg = parseConfig({
      SIGMA_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev',
      SIGMA_ALLOW_WRITEBACK: 'true', SIGMA_MAX_SUMMARY_ROWS: '250',
      SIGMA_WRITEBACK_KINDS: 'setControl,clearControl',
    })
    expect(cfg.adminCeiling).toMatchObject({
      allowWriteback: true, maxSummaryRows: 250, writebackKinds: ['setControl', 'clearControl'],
    })
    expect(cfg.hostPublicConfig).toMatchObject({ ...cfg.adminCeiling, authMode: 'pat' })
  })

  it('defaults the admin ceiling to deny write-back and drops unknown kinds', () => {
    const env = { SIGMA_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev' }
    expect(parseConfig(env).adminCeiling).toEqual({
      allowSummaryData: true, maxSummaryRows: 500, allowWriteback: false, writebackKinds: ['setControl', 'clearControl'],
    })
    expect(parseConfig({ ...env, SIGMA_WRITEBACK_KINDS: 'setControl, runQuery' }).adminCeiling.writebackKinds)
      .toEqual(['setControl'])
    expect(parseConfig({ ...env, SIGMA_MAX_SUMMARY_ROWS: '999999' }).adminCeiling.maxSummaryRows).toBe(10_000)
    expect(parseConfig({ ...env, SIGMA_ALLOW_SUMMARY_DATA: 'false' }).adminCeiling.allowSummaryData).toBe(false)
  })

  it('prefers SIGMA_ADMIN_CEILING JSON and falls back to the individual vars when it is malformed', () => {
    const env = { SIGMA_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev' }
    const cfg = parseConfig({
      ...env,
      SIGMA_ADMIN_CEILING: JSON.stringify({
        allowSummaryData: false, maxSummaryRows: 40, allowWriteback: true, writebackKinds: ['clearControl', 'nope'],
      }),
      SIGMA_ALLOW_WRITEBACK: 'false',
    })
    expect(cfg.adminCeiling).toEqual({
      allowSummaryData: false, maxSummaryRows: 40, allowWriteback: true, writebackKinds: ['clearControl'],
    })
    const bad = parseConfig({ ...env, SIGMA_ADMIN_CEILING: '{not json', SIGMA_ALLOW_WRITEBACK: '1' })
    expect(bad.adminCeiling.allowWriteback).toBe(true)
    const noKinds = parseConfig({ ...env, SIGMA_ADMIN_CEILING: '{"allowWriteback":true}' })
    expect(noKinds.adminCeiling.writebackKinds).toEqual(['setControl', 'clearControl'])
  })

  it('populates config.externalOauth only in external-oauth mode', () => {
    const base = { SIGMA_AUTH_MODE: 'external-oauth', SNOWFLAKE_ACCOUNT: 'dev' }
    expect(() => parseConfig(base)).toThrow('EXTERNAL_OAUTH_ISSUER')
    const cfg = parseConfig({
      ...base,
      EXTERNAL_OAUTH_ISSUER: 'https://login.microsoftonline.com/11111111-2222-3333-4444-555555555555/v2.0',
      EXTERNAL_OAUTH_CLIENT_ID: 'client-1',
      EXTERNAL_OAUTH_AUDIENCE: 'api://snowflake',
      OAUTH_REDIRECT_URI: 'https://x/oauth/callback',
    })
    expect(cfg.authMode).toBe('external-oauth')
    expect(cfg.externalOauth?.clientId).toBe('client-1')
    expect(cfg.oauth).toBeUndefined()
    expect(parseConfig({ SIGMA_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev' }).externalOauth).toBeUndefined()
  })

  it('requires SIGMA_AUTH_MODE keypair-service to be allowed without the flag only under the insecure override', () => {
    const env = {
      SIGMA_AUTH_MODE: 'keypair-service', SNOWFLAKE_ACCOUNT: 'dev', SNOWFLAKE_USER: 'svc',
      SNOWFLAKE_PRIVATE_KEY: 'pem', SIGMA_SHARED_SECRET: 's'.repeat(32), ALLOW_INSECURE_AUTH_MODE: '1',
    }
    expect(parseConfig(env).authMode).toBe('keypair-service')
  })

  it('inherits agent discovery and feature-flag parsing from the shared runtime config', () => {
    const cfg = parseConfig({
      SIGMA_AUTH_MODE: 'pat',
      SNOWFLAKE_ACCOUNT: 'dev',
      AGENT_ALLOW_LIST: JSON.stringify([{ fqn: 'DB.SCH.AG', displayName: 'A' }]),
      FF_SKILLS: 'true',
    })
    expect(cfg.agentDiscovery).toBe('static')
    expect(cfg.featureFlags.skills).toBe(true)
    expect(cfg.featureFlags.fileUpload).toBe(false)
  })
})
