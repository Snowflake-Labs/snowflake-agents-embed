// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { fileURLToPath } from 'node:url'
import { loadBaseNodeConfig } from '@snowflake-agents-embed/edge-core/node-app'
import { parseIssuers } from '../abap-jwt'
import { parseUserMap } from '../identity'
import { authMode, configuredParentOrigins, type SapEdgeEnv } from '../origin'

export interface NodeConfig {
  publicOrigin: string
  staticDir: string
  port: number
  host: string
  trustedProxyHops: number
  env: SapEdgeEnv
}

type Source = Record<string, string | undefined>

const PASSTHROUGH = [
  'ALLOWED_ORIGIN', 'SAP_FRAME_ANCESTORS', 'SAP_ALLOW_LOCALHOST_ORIGIN', 'SAP_SHARED_SECRET',
  'SAP_JWT_ISSUERS', 'SAP_JWT_AUDIENCE', 'SAP_USER_MAP', 'SAP_MAP_EMAIL',
  'SAP_OAUTH_ISSUER', 'SAP_OAUTH_AUDIENCE', 'SAP_OAUTH_ROLE', 'SAP_OAUTH_KEY_ID', 'SAP_OAUTH_PRIVATE_KEY',
  'SAP_OAUTH_PREVIOUS_KEY_ID', 'SAP_OAUTH_PREVIOUS_PRIVATE_KEY',
  'SAP_XSUAA_JWKS', 'SAP_XSUAA_ISSUER', 'SAP_XSUAA_AUDIENCE', 'SAP_XSUAA_SCOPE',
] as const

const DEFAULT_STATIC = fileURLToPath(new URL('../../dist', import.meta.url))

export function loadNodeConfig(src: Source): NodeConfig {
  const base = loadBaseNodeConfig(src, ['SPCS_BASE', 'SPCS_PAT', 'EDGE_SESSION_SECRET'])
  const secret = src.EDGE_SESSION_SECRET as string
  if (secret.length < 32) throw new Error('EDGE_SESSION_SECRET must be at least 32 characters')
  const mode = authMode(src)
  if (!mode) throw new Error('SAP_AUTH_MODE must be external-oauth, keypair-service, pat or local-pat')
  if (!configuredParentOrigins(src).length && src.SAP_ALLOW_LOCALHOST_ORIGIN !== '1') {
    throw new Error('ALLOWED_ORIGIN must list at least one https SAP origin')
  }
  if (mode === 'external-oauth') {
    const missing = ['SAP_JWT_ISSUERS', 'SAP_JWT_AUDIENCE', 'SAP_OAUTH_ISSUER', 'SAP_OAUTH_AUDIENCE', 'SAP_OAUTH_ROLE', 'SAP_OAUTH_KEY_ID', 'SAP_OAUTH_PRIVATE_KEY']
      .filter((k) => !src[k]?.trim())
    if (missing.length) throw new Error(`external-oauth needs ${missing.join(', ')}`)
    if (!parseIssuers(src.SAP_JWT_ISSUERS)) throw new Error('SAP_JWT_ISSUERS must be a JSON object of issuers with keys')
    if (!parseUserMap(src.SAP_USER_MAP)) throw new Error('SAP_USER_MAP must be a JSON object of logins')
  }
  const env: SapEdgeEnv = {
    SPCS_BASE: src.SPCS_BASE as string,
    SPCS_PAT: src.SPCS_PAT as string,
    EDGE_SESSION_SECRET: secret,
    SAP_AUTH_MODE: mode,
  }
  for (const k of PASSTHROUGH) if (src[k] !== undefined) env[k] = src[k]
  return { ...base, staticDir: src.SAP_EDGE_STATIC_DIR || DEFAULT_STATIC, env }
}
