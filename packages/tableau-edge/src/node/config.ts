// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { loadBaseNodeConfig } from '@snowflake-agents-embed/edge-core/node-app'
import type { TableauEdgeEnv } from '../origin'

export interface NodeConfig {
  publicOrigin: string
  distRoot: string
  port: number
  host: string
  trustedProxyHops: number
  env: TableauEdgeEnv
}

type Source = Record<string, string | undefined>

export function loadNodeConfig(src: Source): NodeConfig {
  const base = loadBaseNodeConfig(src, ['SPCS_BASE', 'SPCS_PAT'])
  const sessionMode = src.TABLEAU_EDGE_SESSION?.trim() || 'optional'
  if (sessionMode !== 'optional' && sessionMode !== 'required') {
    throw new Error('TABLEAU_EDGE_SESSION must be optional or required')
  }
  const secret = src.EDGE_SESSION_SECRET
  if (secret && secret.length < 32) throw new Error('EDGE_SESSION_SECRET must be at least 32 characters')
  if (sessionMode === 'required' && !secret) {
    throw new Error('TABLEAU_EDGE_SESSION=required needs EDGE_SESSION_SECRET')
  }
  return {
    ...base,
    distRoot: src.TAB_DIST_ROOT || src.TABLEAU_DIST_ROOT || '/app/dist',
    env: {
      SPCS_BASE: src.SPCS_BASE as string,
      SPCS_PAT: src.SPCS_PAT as string,
      ALLOWED_ORIGIN: src.ALLOWED_ORIGIN,
      TABLEAU_ALLOW_LOCALHOST_ORIGIN: src.TABLEAU_ALLOW_LOCALHOST_ORIGIN,
      TABLEAU_FRAME_ANCESTORS: src.TABLEAU_FRAME_ANCESTORS,
      TABLEAU_SHARED_SECRET: src.TABLEAU_SHARED_SECRET,
      TABLEAU_AUTH_MODE: src.TABLEAU_AUTH_MODE,
      EDGE_SESSION_SECRET: secret,
      TABLEAU_EDGE_SESSION: sessionMode,
    },
  }
}
