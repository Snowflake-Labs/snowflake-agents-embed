// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { loadBaseNodeConfig } from '@snowflake-agents-embed/edge-core/node-app'
import type { EdgeEnv } from '../core/router'
import type { KvLike } from '../core/bot-link'

export interface NodeConfig {
  publicOrigin: string
  tabDistRoot: string
  dataDir: string
  port: number
  host: string
  trustedProxyHops: number
  env: Omit<EdgeEnv, 'BOT_LINKS'>
}

type Source = Record<string, string | undefined>

const REQUIRED = ['SPCS_BASE', 'SPCS_PAT', 'EDGE_SESSION_SECRET', 'BOT_APP_ID', 'BOT_LINK_SECRET'] as const

export function loadNodeConfig(src: Source): NodeConfig {
  const base = loadBaseNodeConfig(src, REQUIRED)
  const e = src as Record<string, string>
  return {
    ...base,
    tabDistRoot: src.TAB_DIST_ROOT || '/app/dist',
    dataDir: src.DATA_DIR || '/data',
    env: {
      SPCS_BASE: e.SPCS_BASE,
      SPCS_PAT: e.SPCS_PAT,
      EDGE_SESSION_SECRET: e.EDGE_SESSION_SECRET,
      BOT_LINK_SECRET: e.BOT_LINK_SECRET,
      BOT_APP_ID: e.BOT_APP_ID,
      ALLOWED_ORIGIN: src.ALLOWED_ORIGIN,
      AZURE_TENANT_ID: e.AZURE_TENANT_ID,
      OBO_CLIENT_ID: e.OBO_CLIENT_ID,
      OBO_CLIENT_SECRET: e.OBO_CLIENT_SECRET,
      SNOWFLAKE_SCOPE: e.SNOWFLAKE_SCOPE,
      ENTRA_AUDIENCE_URI: src.ENTRA_AUDIENCE_URI,
      ENTRA_ALLOWED_CLIENT_IDS: src.ENTRA_ALLOWED_CLIENT_IDS,
      ENTRA_REQUIRED_SCOPE: src.ENTRA_REQUIRED_SCOPE,
    } as Omit<EdgeEnv, 'BOT_LINKS'>,
  }
}

export type { KvLike }
