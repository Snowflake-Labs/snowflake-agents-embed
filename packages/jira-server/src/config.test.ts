import { describe, expect, it } from 'vitest'
import { parseAdminCeiling, parseConfig, WRITEBACK_KINDS } from './config.js'

const SECRET = 's'.repeat(32)
const base = { SNOWFLAKE_ACCOUNT: 'acct', JIRA_SHARED_SECRET: SECRET } as NodeJS.ProcessEnv

describe('parseAdminCeiling', () => {
  it('is default-deny with issue context on', () => {
    expect(parseAdminCeiling({})).toEqual({ allowWriteback: false, writebackKinds: [], allowIssueContext: true })
  })
  it('allows every kind when on, narrowed by JIRA_WRITEBACK_KINDS, dropping unknown kinds', () => {
    expect(parseAdminCeiling({ JIRA_ALLOW_WRITEBACK: '1' }).writebackKinds).toEqual([...WRITEBACK_KINDS])
    expect(parseAdminCeiling({ JIRA_ALLOW_WRITEBACK: 'true', JIRA_WRITEBACK_KINDS: 'addComment, nope,openIssue' }).writebackKinds).toEqual(['addComment', 'openIssue'])
    expect(parseAdminCeiling({ JIRA_ALLOW_ISSUE_CONTEXT: 'false' }).allowIssueContext).toBe(false)
  })
})

describe('parseConfig', () => {
  it('defaults to external-oauth and publishes the ceiling and per-user history', () => {
    const c = parseConfig({ ...base })
    expect(c.authMode).toBe('external-oauth')
    expect(c.hostPublicConfig).toMatchObject({ authMode: 'external-oauth', perUserHistory: true, allowWriteback: false })
  })
  it('requires a long JIRA_SHARED_SECRET in every mode but local-pat', () => {
    expect(() => parseConfig({ SNOWFLAKE_ACCOUNT: 'acct' })).toThrow('JIRA_SHARED_SECRET')
    expect(() => parseConfig({ ...base, JIRA_SHARED_SECRET: 'short', JIRA_AUTH_MODE: 'pat' })).toThrow('at least 32')
    expect(parseConfig({ SNOWFLAKE_ACCOUNT: 'acct', JIRA_AUTH_MODE: 'local-pat' }).sharedSecret).toBeUndefined()
  })
  it('rejects an unknown mode and keypair-service without the opt-in', () => {
    expect(() => parseConfig({ ...base, JIRA_AUTH_MODE: 'nope' })).toThrow('Invalid JIRA_AUTH_MODE')
    expect(() => parseConfig({ ...base, JIRA_AUTH_MODE: 'keypair-service' })).toThrow('JIRA_ALLOW_KEYPAIR')
    const c = parseConfig({ ...base, JIRA_AUTH_MODE: 'keypair-service', JIRA_ALLOW_KEYPAIR: '1', SNOWFLAKE_USER: 'svc', SNOWFLAKE_PRIVATE_KEY: 'pem' })
    expect(c.keypair).toEqual({ user: 'svc', privateKeyPem: 'pem' })
    expect(c.hostPublicConfig).toMatchObject({ perUserHistory: false })
  })
  it('refuses local-pat in production', () => {
    expect(() => parseConfig({ SNOWFLAKE_ACCOUNT: 'acct', JIRA_AUTH_MODE: 'local-pat', NODE_ENV: 'production' })).toThrow()
  })
})

describe('bot settings', () => {
  it('reads the trigger, bot kinds (known ones only) and the state table', () => {
    const c = parseConfig({ ...base, JIRA_BOT_TRIGGER: ' !ask ', JIRA_BOT_WRITEBACK_KINDS: 'addComment, openIssue,transitionIssue', JIRA_STATE_TABLE: 'DB.S.T' })
    expect(c).toMatchObject({ botTrigger: '!ask', botWritebackKinds: ['addComment', 'transitionIssue'], stateTable: 'DB.S.T', singleReplica: false })
    expect(parseConfig({ ...base }).botTrigger).toBe('/snowflake')
  })
  it('requires a state table or the single-replica opt-in in production, and refuses a bad table name', () => {
    const prod = { ...base, NODE_ENV: 'production', JIRA_AUTH_MODE: 'pat', SNOWFLAKE_PAT: 'p' }
    expect(() => parseConfig(prod)).toThrow('JIRA_STATE_TABLE is required')
    expect(parseConfig({ ...prod, JIRA_SINGLE_REPLICA: '1' }).singleReplica).toBe(true)
    expect(() => parseConfig({ ...base, JIRA_STATE_TABLE: 'a;drop' })).toThrow('unquoted identifier')
  })
  it('refuses the test Jira API in production', () => {
    expect(parseConfig({ ...base, JIRA_ALLOW_TEST_JIRA_API: '1' }).allowTestJiraApi).toBe(true)
    expect(() => parseConfig({ ...base, NODE_ENV: 'production', JIRA_SINGLE_REPLICA: '1', JIRA_ALLOW_TEST_JIRA_API: '1' })).toThrow('refused')
  })
})

describe('portal settings', () => {
  const portal = { ...base, JIRA_PORTAL_AUTH_MODE: 'keypair-service', JIRA_PORTAL_SNOWFLAKE_USER: 'PORTAL_SVC', JIRA_PORTAL_SNOWFLAKE_PRIVATE_KEY: 'pem', JIRA_PORTAL_AGENT_FQN: 'DB.S.PORTAL' }
  it('is off by default and publishes the portal agent when on', () => {
    expect(parseConfig({ ...base }).portal).toBeUndefined()
    const c = parseConfig(portal)
    expect(c.portal).toEqual({ keypair: { user: 'PORTAL_SVC', privateKeyPem: 'pem' }, agentFqn: 'DB.S.PORTAL' })
    expect(c.hostPublicConfig).toMatchObject({ portalAgentFqn: 'DB.S.PORTAL' })
  })
  it('refuses an unknown mode, a bad agent and missing key material', () => {
    expect(() => parseConfig({ ...portal, JIRA_PORTAL_AUTH_MODE: 'pat' })).toThrow('JIRA_PORTAL_AUTH_MODE')
    expect(() => parseConfig({ ...portal, JIRA_PORTAL_AGENT_FQN: 'nope' })).toThrow('DATABASE.SCHEMA.NAME')
    expect(() => parseConfig({ ...portal, JIRA_PORTAL_SNOWFLAKE_USER: '' })).toThrow('JIRA_PORTAL_SNOWFLAKE_USER')
  })
})
