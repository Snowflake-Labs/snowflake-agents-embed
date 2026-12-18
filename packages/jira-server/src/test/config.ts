import type { Config } from '../config.js'

export function baseConfig(overrides: Partial<Config> = {}): Config {
  return {
    authMode: 'pat',
    snowflakeAccount: 'acct',
    port: 3000,
    defaultAgentFqn: '',
    agentAllowList: [],
    agentDiscovery: 'dynamic',
    featureFlags: {
      fileUpload: false, deepResearch: false, skills: false,
      webSearch: false, richComposer: false, nativeStreamFlags: false,
    },
    adminCeiling: { allowIssueContext: true, allowWriteback: false, writebackKinds: [] },
    allowedOrigins: [],
    host: '127.0.0.1',
    singleReplica: true,
    botTrigger: '/snowflake',
    botWritebackKinds: [],
    allowTestJiraApi: false,
    ...overrides,
  }
}
