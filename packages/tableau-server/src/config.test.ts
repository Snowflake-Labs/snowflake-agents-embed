import { describe, it, expect } from 'vitest'
import { parseConfig } from './config.js'

describe('parseConfig', () => {
  it('throws when TABLEAU_AUTH_MODE is unset', () => {
    expect(() => parseConfig({ SNOWFLAKE_ACCOUNT: 'dev' })).toThrow('TABLEAU_AUTH_MODE')
  })

  it('throws on missing SNOWFLAKE_ACCOUNT even with a valid auth mode', () => {
    expect(() => parseConfig({ TABLEAU_AUTH_MODE: 'pat' })).toThrow('SNOWFLAKE_ACCOUNT')
  })

  it('rejects an unrecognized auth mode', () => {
    expect(() => parseConfig({ TABLEAU_AUTH_MODE: 'bogus', SNOWFLAKE_ACCOUNT: 'dev' })).toThrow(/TABLEAU_AUTH_MODE/)
  })

  it('accepts pat and snowflake-oauth', () => {
    expect(parseConfig({ TABLEAU_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev' }).authMode).toBe('pat')
    expect(parseConfig({
      TABLEAU_AUTH_MODE: 'snowflake-oauth', SNOWFLAKE_ACCOUNT: 'dev',
      OAUTH_CLIENT_ID: 'client-1', OAUTH_CLIENT_PRIVATE_KEY: 'pem', OAUTH_REDIRECT_URI: 'https://x/oauth/callback',
    }).authMode).toBe('snowflake-oauth')
  })

  it('requires OAUTH_CLIENT_ID/OAUTH_CLIENT_PRIVATE_KEY/OAUTH_REDIRECT_URI in snowflake-oauth mode', () => {
    expect(() => parseConfig({ TABLEAU_AUTH_MODE: 'snowflake-oauth', SNOWFLAKE_ACCOUNT: 'dev' }))
      .toThrow('OAUTH_CLIENT_ID')
  })

  it('parses an optional OAUTH_ROLE and rejects unsafe values', () => {
    const base = {
      TABLEAU_AUTH_MODE: 'snowflake-oauth', SNOWFLAKE_ACCOUNT: 'dev',
      OAUTH_CLIENT_ID: 'c', OAUTH_CLIENT_PRIVATE_KEY: 'pem', OAUTH_REDIRECT_URI: 'https://x/oauth/callback',
    }
    expect(parseConfig(base).oauth?.role).toBeUndefined()
    expect(parseConfig({ ...base, OAUTH_ROLE: ' AGENT_ROLE ' }).oauth?.role).toBe('AGENT_ROLE')
    expect(() => parseConfig({ ...base, OAUTH_ROLE: 'A B session:role-any' })).toThrow(/OAUTH_ROLE/)
  })

  it('populates config.oauth only in snowflake-oauth mode', () => {
    const pat = parseConfig({ TABLEAU_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev' })
    expect(pat.oauth).toBeUndefined()
    const oauth = parseConfig({
      TABLEAU_AUTH_MODE: 'snowflake-oauth', SNOWFLAKE_ACCOUNT: 'dev',
      OAUTH_CLIENT_ID: 'client-1', OAUTH_CLIENT_PRIVATE_KEY: 'pem', OAUTH_REDIRECT_URI: 'https://x/oauth/callback',
    })
    expect(oauth.oauth).toEqual({ clientId: 'client-1', privateKeyPem: 'pem', redirectUri: 'https://x/oauth/callback' })
  })

  it('leaves serviceToken and tableauSharedSecret undefined unless set', () => {
    const cfg = parseConfig({ TABLEAU_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev' })
    expect(cfg.serviceToken).toBeUndefined()
    expect(cfg.tableauSharedSecret).toBeUndefined()
  })

  it('picks up serviceToken from SNOWFLAKE_PAT and tableauSharedSecret from TABLEAU_SHARED_SECRET', () => {
    const secret = 'x'.repeat(32)
    const cfg = parseConfig({
      TABLEAU_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev', SNOWFLAKE_PAT: 'pat-value', TABLEAU_SHARED_SECRET: secret,
    })
    expect(cfg.serviceToken).toBe('pat-value')
    expect(cfg.tableauSharedSecret).toBe(secret)
  })

  it('refuses to start when SNOWFLAKE_PAT is set without a 32-char shared secret', () => {
    expect(() => parseConfig({
      TABLEAU_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev', SNOWFLAKE_PAT: 'pat-value',
    })).toThrow(/TABLEAU_SHARED_SECRET/)
    expect(() => parseConfig({
      TABLEAU_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev', SNOWFLAKE_PAT: 'pat-value', TABLEAU_SHARED_SECRET: 'too-short',
    })).toThrow(/TABLEAU_SHARED_SECRET/)
  })

  it('defaults allowServiceTokenFallback to false and accepts true/1', () => {
    expect(parseConfig({ TABLEAU_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev' }).allowServiceTokenFallback).toBe(false)
    expect(parseConfig({
      TABLEAU_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev', TABLEAU_ALLOW_PAT_FALLBACK: 'true',
    }).allowServiceTokenFallback).toBe(true)
    expect(parseConfig({
      TABLEAU_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev', TABLEAU_ALLOW_PAT_FALLBACK: '1',
    }).allowServiceTokenFallback).toBe(true)
  })

  it('accepts local-pat as an alias of pat', () => {
    expect(parseConfig({ TABLEAU_AUTH_MODE: 'local-pat', SNOWFLAKE_ACCOUNT: 'dev' }).authMode).toBe('local-pat')
  })

  it('refuses keypair-service without TABLEAU_ALLOW_KEYPAIR', () => {
    expect(() => parseConfig({
      TABLEAU_AUTH_MODE: 'keypair-service', SNOWFLAKE_ACCOUNT: 'dev',
      SNOWFLAKE_USER: 'svc', SNOWFLAKE_PRIVATE_KEY: 'pem',
    })).toThrow(/TABLEAU_ALLOW_KEYPAIR/)
  })

  it('accepts keypair-service with the opt-in flag', () => {
    const cfg = parseConfig({
      TABLEAU_AUTH_MODE: 'keypair-service', SNOWFLAKE_ACCOUNT: 'dev',
      TABLEAU_ALLOW_KEYPAIR: '1', SNOWFLAKE_USER: 'svc', SNOWFLAKE_PRIVATE_KEY: 'pem',
      TABLEAU_SHARED_SECRET: 's'.repeat(32),
    })
    expect(cfg.authMode).toBe('keypair-service')
    expect(cfg.keypair).toEqual({ user: 'svc', privateKeyPem: 'pem' })
  })

  it('refuses keypair-service without a 32+ char TABLEAU_SHARED_SECRET', () => {
    expect(() => parseConfig({
      TABLEAU_AUTH_MODE: 'keypair-service', SNOWFLAKE_ACCOUNT: 'dev',
      TABLEAU_ALLOW_KEYPAIR: '1', SNOWFLAKE_USER: 'svc', SNOWFLAKE_PRIVATE_KEY: 'pem',
    })).toThrow(/TABLEAU_SHARED_SECRET/)
  })

  it('refuses pat modes on a non-loopback bind unless ALLOW_INSECURE_AUTH_MODE=1', () => {
    const env = { TABLEAU_AUTH_MODE: 'local-pat', SNOWFLAKE_ACCOUNT: 'dev', HOST: '0.0.0.0' }
    expect(() => parseConfig(env)).toThrow(/cannot bind/)
    expect(parseConfig({ ...env, ALLOW_INSECURE_AUTH_MODE: '1' }).host).toBe('0.0.0.0')
  })

  it('ignores the removed TABLEAU_ALLOW_INSECURE_AUTH alias', () => {
    expect(() => parseConfig({
      TABLEAU_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev', NODE_ENV: 'production', TABLEAU_ALLOW_INSECURE_AUTH: '1',
    })).toThrow(/NODE_ENV=production/)
  })

  it('validates ALLOWED_ORIGIN as bare https origins', () => {
    const env = { TABLEAU_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev' }
    expect(parseConfig({ ...env, ALLOWED_ORIGIN: 'https://a.example, https://b.example/' }).allowedOrigins)
      .toEqual(['https://a.example', 'https://b.example'])
    expect(() => parseConfig({ ...env, ALLOWED_ORIGIN: 'http://a.example' })).toThrow(/bare https/)
    expect(() => parseConfig({ ...env, ALLOWED_ORIGIN: 'https://a.example/path' })).toThrow(/bare https/)
  })

  it('refuses pat in NODE_ENV=production without ALLOW_INSECURE_AUTH_MODE', () => {
    expect(() => parseConfig({
      TABLEAU_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev', NODE_ENV: 'production',
    })).toThrow(/NODE_ENV=production/)
  })

  it('exposes the admin ceiling on hostPublicConfig', () => {
    const cfg = parseConfig({
      TABLEAU_AUTH_MODE: 'pat', SNOWFLAKE_ACCOUNT: 'dev',
      TABLEAU_ALLOW_WRITEBACK: 'true', TABLEAU_MAX_SUMMARY_ROWS: '250',
      TABLEAU_WRITEBACK_KINDS: 'applyFilter,clearFilter',
    })
    expect(cfg.adminCeiling).toMatchObject({
      allowWriteback: true, maxSummaryRows: 250, writebackKinds: ['applyFilter', 'clearFilter'],
    })
    expect(cfg.hostPublicConfig).toMatchObject({ ...cfg.adminCeiling, authMode: 'pat' })
  })

  it('inherits agent discovery and feature-flag parsing from the shared runtime config', () => {
    const cfg = parseConfig({
      TABLEAU_AUTH_MODE: 'pat',
      SNOWFLAKE_ACCOUNT: 'dev',
      AGENT_ALLOW_LIST: JSON.stringify([{ fqn: 'DB.SCH.AG', displayName: 'A' }]),
      FF_SKILLS: 'true',
    })
    expect(cfg.agentDiscovery).toBe('static')
    expect(cfg.featureFlags.skills).toBe(true)
    expect(cfg.featureFlags.fileUpload).toBe(false)
  })
})
