// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { loadBaseNodeConfig } from '@snowflake-agents-embed/edge-core/node-app'
import { authMode, isPerUser, type SlackEdgeEnv } from '../env'

export interface NodeConfig {
  publicOrigin: string
  distRoot: string
  dataDir: string
  port: number
  host: string
  trustedProxyHops: number
  env: SlackEdgeEnv
}

type Source = Record<string, string | undefined>

const SECRETS = ['EDGE_SESSION_SECRET', 'BOT_LINK_SECRET', 'SLACK_SHARED_SECRET'] as const

export function loadNodeConfig(src: Source): NodeConfig {
  const base = loadBaseNodeConfig(src, [
    'SPCS_BASE',
    'SPCS_PAT',
    'EDGE_SESSION_SECRET',
    'SLACK_SIGNING_SECRET',
    'SLACK_SHARED_SECRET',
    'SLACK_TEAM_ID',
  ])
  const mode = authMode(src)
  if (!mode) throw new Error('SLACK_AUTH_MODE must be snowflake-oauth, external-oauth, pat, keypair-service or local-pat')
  if (isPerUser(mode) && !src.BOT_LINK_SECRET) throw new Error(`SLACK_AUTH_MODE=${mode} needs BOT_LINK_SECRET`)
  if (!/^[TE][A-Z0-9]{2,20}$/.test(src.SLACK_TEAM_ID as string)) throw new Error('SLACK_TEAM_ID must be a Slack team id (T…)')
  for (const key of SECRETS) {
    const v = src[key]
    if (v && v.length < 32) throw new Error(`${key} must be at least 32 characters`)
  }
  return {
    ...base,
    distRoot: src.SLACK_DIST_ROOT || '/app/dist',
    dataDir: src.DATA_DIR || '/data',
    env: {
      SPCS_BASE: src.SPCS_BASE as string,
      SPCS_PAT: src.SPCS_PAT as string,
      ALLOWED_ORIGIN: src.ALLOWED_ORIGIN,
      // Redirect URIs are built on the public origin the operator configured.
      EDGE_PUBLIC_URL: src.EDGE_PUBLIC_URL || base.publicOrigin,
      SLACK_AUTH_MODE: mode,
      SLACK_SIGNING_SECRET: src.SLACK_SIGNING_SECRET,
      SLACK_CLIENT_ID: src.SLACK_CLIENT_ID,
      SLACK_CLIENT_SECRET: src.SLACK_CLIENT_SECRET,
      SLACK_TEAM_ID: src.SLACK_TEAM_ID,
      SLACK_SHARED_SECRET: src.SLACK_SHARED_SECRET,
      EDGE_SESSION_SECRET: src.EDGE_SESSION_SECRET,
      BOT_LINK_SECRET: src.BOT_LINK_SECRET,
      SNOWFLAKE_ACCOUNT_URL: src.SNOWFLAKE_ACCOUNT_URL,
      SNOWFLAKE_OAUTH_CLIENT_ID: src.SNOWFLAKE_OAUTH_CLIENT_ID,
      SNOWFLAKE_OAUTH_CLIENT_SECRET: src.SNOWFLAKE_OAUTH_CLIENT_SECRET,
      SNOWFLAKE_OAUTH_SCOPE: src.SNOWFLAKE_OAUTH_SCOPE,
      EXTERNAL_OAUTH_TENANT_ID: src.EXTERNAL_OAUTH_TENANT_ID,
      EXTERNAL_OAUTH_CLIENT_ID: src.EXTERNAL_OAUTH_CLIENT_ID,
      EXTERNAL_OAUTH_CLIENT_SECRET: src.EXTERNAL_OAUTH_CLIENT_SECRET,
      EXTERNAL_OAUTH_SCOPE: src.EXTERNAL_OAUTH_SCOPE,
    },
  }
}
