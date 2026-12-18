// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { loadBaseNodeConfig } from '@snowflake-agents-embed/edge-core/node-app'
import { AUTH_MODES, type JiraEdgeEnv } from '../env'

export interface NodeConfig {
  publicOrigin: string
  /** Empty directory: the edge serves no pages, the SPA ships inside the Forge app. */
  distRoot: string
  port: number
  host: string
  trustedProxyHops: number
  env: JiraEdgeEnv
}

type Source = Record<string, string | undefined>

const PASS_THROUGH = [
  'ALLOWED_ORIGIN',
  'JIRA_SHARED_SECRET',
  'JIRA_FORGE_APP_ARI',
  'JIRA_ALLOWED_INSTALLATIONS',
  'JIRA_FORGE_ENVIRONMENTS',
  'JIRA_OAUTH_ISSUER',
  'JIRA_OAUTH_AUDIENCE',
  'JIRA_OAUTH_ROLE',
  'JIRA_OAUTH_KEY_ID',
  'JIRA_OAUTH_PRIVATE_KEY',
  'JIRA_OAUTH_PREVIOUS_KEY_ID',
  'JIRA_OAUTH_PREVIOUS_PRIVATE_KEY',
  'JIRA_USER_MAP',
  'JIRA_BOT_TRIGGER',
  'JIRA_PORTAL_AUTH_MODE',
  'JIRA_ALLOW_LOCALHOST_ORIGIN',
  'JIRA_FIT_JWKS_URL',
  'JIRA_ALLOW_TEST_FIT_ISSUER',
] as const

export function loadNodeConfig(src: Source): NodeConfig {
  const base = loadBaseNodeConfig(src, ['SPCS_BASE', 'SPCS_PAT', 'JIRA_SHARED_SECRET'])
  const secret = src.EDGE_SESSION_SECRET
  if (!secret) throw new Error('Missing required environment: EDGE_SESSION_SECRET')
  if (secret.length < 32) throw new Error('EDGE_SESSION_SECRET must be at least 32 characters')
  const mode = src.JIRA_AUTH_MODE?.trim() || 'external-oauth'
  if (!(AUTH_MODES as readonly string[]).includes(mode)) {
    throw new Error(`JIRA_AUTH_MODE must be one of ${AUTH_MODES.join(', ')}`)
  }
  const portal = src.JIRA_PORTAL_AUTH_MODE?.trim()
  if (portal && portal !== 'off' && portal !== 'keypair-service') throw new Error('JIRA_PORTAL_AUTH_MODE must be off or keypair-service')
  // The test FIT issuer stands in for Forge; it must never reach a deployed edge.
  if (src.JIRA_ALLOW_TEST_FIT_ISSUER === '1' && src.NODE_ENV === 'production') {
    throw new Error('JIRA_ALLOW_TEST_FIT_ISSUER is refused when NODE_ENV=production')
  }
  const env: JiraEdgeEnv = { SPCS_BASE: src.SPCS_BASE as string, SPCS_PAT: src.SPCS_PAT as string, JIRA_AUTH_MODE: mode, EDGE_SESSION_SECRET: secret }
  for (const key of PASS_THROUGH) if (src[key] !== undefined) env[key] = src[key]
  return { ...base, distRoot: src.JIRA_EDGE_EMPTY_ROOT || '/tmp/jira-edge-empty', env }
}
