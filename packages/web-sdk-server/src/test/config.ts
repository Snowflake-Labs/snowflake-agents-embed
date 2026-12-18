// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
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
    actionCeiling: [],
    allowPageContext: true,
    tenantClaim: 'tenant',
    allowedOrigins: [],
    host: '127.0.0.1',
    ...overrides,
  }
}
