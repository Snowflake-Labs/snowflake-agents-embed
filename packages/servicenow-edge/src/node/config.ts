// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { fileURLToPath } from 'node:url'
import { loadBaseNodeConfig } from '@snowflake-agents-embed/edge-core/node-app'
import { authMode, configuredParentOrigins, type ServiceNowEdgeEnv } from '../origin'

export interface NodeConfig {
  publicOrigin: string
  staticDir: string
  port: number
  host: string
  trustedProxyHops: number
  env: ServiceNowEdgeEnv
}

type Source = Record<string, string | undefined>

const PASSTHROUGH = [
  'ALLOWED_ORIGIN', 'SERVICENOW_FRAME_ANCESTORS', 'SERVICENOW_ALLOW_LOCALHOST_ORIGIN', 'SERVICENOW_SHARED_SECRET',
  'SERVICENOW_JWT_PUBLIC_KEY', 'SERVICENOW_JWT_ISSUER', 'SERVICENOW_JWT_AUDIENCE',
] as const

const DEFAULT_STATIC = fileURLToPath(new URL('../../dist', import.meta.url))

export function loadNodeConfig(src: Source): NodeConfig {
  const base = loadBaseNodeConfig(src, ['SPCS_BASE', 'SPCS_PAT', 'EDGE_SESSION_SECRET'])
  const secret = src.EDGE_SESSION_SECRET as string
  if (secret.length < 32) throw new Error('EDGE_SESSION_SECRET must be at least 32 characters')
  const mode = authMode(src)
  if (!mode) throw new Error('SERVICENOW_AUTH_MODE must be external-oauth, snowflake-oauth, keypair-service, pat or local-pat')
  if (!configuredParentOrigins(src).length && src.SERVICENOW_ALLOW_LOCALHOST_ORIGIN !== '1') {
    throw new Error('ALLOWED_ORIGIN must list at least one https ServiceNow instance origin')
  }
  if (mode === 'external-oauth' && (!src.SERVICENOW_JWT_PUBLIC_KEY || !src.SERVICENOW_JWT_ISSUER || !src.SERVICENOW_JWT_AUDIENCE)) {
    throw new Error('external-oauth needs SERVICENOW_JWT_PUBLIC_KEY, SERVICENOW_JWT_ISSUER and SERVICENOW_JWT_AUDIENCE')
  }
  const env: ServiceNowEdgeEnv = {
    SPCS_BASE: src.SPCS_BASE as string,
    SPCS_PAT: src.SPCS_PAT as string,
    EDGE_SESSION_SECRET: secret,
    SERVICENOW_AUTH_MODE: mode,
  }
  for (const k of PASSTHROUGH) if (src[k] !== undefined) env[k] = src[k]
  return { ...base, staticDir: src.SERVICENOW_EDGE_STATIC_DIR || DEFAULT_STATIC, env }
}
