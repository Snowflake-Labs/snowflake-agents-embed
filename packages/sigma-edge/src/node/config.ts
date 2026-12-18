// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { loadBaseNodeConfig } from '@snowflake-agents-embed/edge-core/node-app'
import type { SigmaEdgeEnv } from '../origin'

export interface NodeConfig {
  publicOrigin: string
  distRoot: string
  port: number
  host: string
  trustedProxyHops: number
  env: SigmaEdgeEnv
}

type Source = Record<string, string | undefined>

export function loadNodeConfig(src: Source): NodeConfig {
  const base = loadBaseNodeConfig(src, ['SPCS_BASE', 'SPCS_PAT'])
  const sessionMode = src.SIGMA_EDGE_SESSION?.trim() || 'required'
  if (sessionMode !== 'optional' && sessionMode !== 'required') {
    throw new Error('SIGMA_EDGE_SESSION must be optional or required')
  }
  const secret = src.EDGE_SESSION_SECRET
  if (secret && secret.length < 32) throw new Error('EDGE_SESSION_SECRET must be at least 32 characters')
  if (sessionMode === 'required' && !secret) {
    throw new Error('SIGMA_EDGE_SESSION=required needs EDGE_SESSION_SECRET')
  }
  return {
    ...base,
    distRoot: src.TAB_DIST_ROOT || src.SIGMA_DIST_ROOT || '/app/dist',
    env: {
      SPCS_BASE: src.SPCS_BASE as string,
      SPCS_PAT: src.SPCS_PAT as string,
      ALLOWED_ORIGIN: src.ALLOWED_ORIGIN,
      SIGMA_ALLOW_LOCALHOST_ORIGIN: src.SIGMA_ALLOW_LOCALHOST_ORIGIN,
      SIGMA_FRAME_ANCESTORS: src.SIGMA_FRAME_ANCESTORS,
      SIGMA_SHARED_SECRET: src.SIGMA_SHARED_SECRET,
      SIGMA_AUTH_MODE: src.SIGMA_AUTH_MODE,
      EDGE_SESSION_SECRET: secret,
      SIGMA_EDGE_SESSION: sessionMode,
    },
  }
}
