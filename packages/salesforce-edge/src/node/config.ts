// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { loadBaseNodeConfig } from '@snowflake-agents-embed/edge-core/node-app'
import type { SalesforceEdgeEnv } from '../origin'

export interface NodeConfig {
  publicOrigin: string
  /** Empty directory: the edge serves no pages, the SPA ships in the org's static resource. */
  distRoot: string
  port: number
  host: string
  trustedProxyHops: number
  env: SalesforceEdgeEnv
}

type Source = Record<string, string | undefined>

export function loadNodeConfig(src: Source): NodeConfig {
  const base = loadBaseNodeConfig(src, ['SPCS_BASE', 'SPCS_PAT'])
  const secret = src.EDGE_SESSION_SECRET
  if (secret && secret.length < 32) throw new Error('EDGE_SESSION_SECRET must be at least 32 characters')
  const mode = src.SALESFORCE_AUTH_MODE?.trim() || 'external-oauth'
  if (!['external-oauth', 'pat', 'keypair-service', 'local-pat'].includes(mode)) {
    throw new Error('SALESFORCE_AUTH_MODE must be external-oauth, pat, keypair-service or local-pat')
  }
  if (!secret) throw new Error('Missing required environment: EDGE_SESSION_SECRET')
  return {
    ...base,
    distRoot: src.SALESFORCE_EDGE_EMPTY_ROOT || '/tmp/salesforce-edge-empty',
    env: {
      SPCS_BASE: src.SPCS_BASE as string,
      SPCS_PAT: src.SPCS_PAT as string,
      ALLOWED_ORIGIN: src.ALLOWED_ORIGIN,
      SALESFORCE_AUTH_MODE: mode,
      SALESFORCE_SHARED_SECRET: src.SALESFORCE_SHARED_SECRET,
      SALESFORCE_JWT_PUBLIC_KEY: src.SALESFORCE_JWT_PUBLIC_KEY,
      SALESFORCE_JWT_ISSUER: src.SALESFORCE_JWT_ISSUER,
      SALESFORCE_JWT_AUDIENCE: src.SALESFORCE_JWT_AUDIENCE,
      SALESFORCE_ALLOW_LOCALHOST_ORIGIN: src.SALESFORCE_ALLOW_LOCALHOST_ORIGIN,
      EDGE_SESSION_SECRET: secret,
    },
  }
}
