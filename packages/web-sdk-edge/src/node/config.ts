// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { fileURLToPath } from 'node:url'
import { loadBaseNodeConfig } from '@snowflake-agents-embed/edge-core/node-app'
import { authMode, configuredEmbedOrigins, type WebSdkEdgeEnv } from '../origin'

export interface NodeConfig {
  publicOrigin: string
  staticDir: string
  port: number
  host: string
  trustedProxyHops: number
  env: WebSdkEdgeEnv
}

type Source = Record<string, string | undefined>

const PASSTHROUGH = [
  'ALLOWED_EMBED_ORIGINS', 'WEB_SDK_ALLOW_LOCALHOST_ORIGIN', 'WEB_SDK_SHARED_SECRET',
  'WEB_SDK_JWT_PUBLIC_KEY', 'WEB_SDK_JWT_JWKS_URL', 'WEB_SDK_JWT_ISSUER', 'WEB_SDK_JWT_AUDIENCE', 'WEB_SDK_JWT_MAX_TTL_S',
  'WEB_SDK_OIDC_ISSUER', 'WEB_SDK_OIDC_AUDIENCE', 'WEB_SDK_OIDC_JWKS_URL',
  'WEB_SDK_TENANTS', 'WEB_SDK_TENANT_CLAIM',
] as const

const DEFAULT_STATIC = fileURLToPath(new URL('../../dist', import.meta.url))

export function loadNodeConfig(src: Source): NodeConfig {
  const base = loadBaseNodeConfig(src, ['SPCS_BASE', 'SPCS_PAT', 'EDGE_SESSION_SECRET'])
  const secret = src.EDGE_SESSION_SECRET as string
  if (secret.length < 32) throw new Error('EDGE_SESSION_SECRET must be at least 32 characters')
  if (!authMode(src)) throw new Error('WEB_SDK_AUTH_MODE must be embedder-jwt, oidc, pat, keypair-service or local-pat')
  if (!configuredEmbedOrigins(src).length && src.WEB_SDK_ALLOW_LOCALHOST_ORIGIN !== '1') {
    throw new Error('ALLOWED_EMBED_ORIGINS must list at least one https parent origin')
  }
  const env: WebSdkEdgeEnv = {
    SPCS_BASE: src.SPCS_BASE as string,
    SPCS_PAT: src.SPCS_PAT as string,
    EDGE_SESSION_SECRET: secret,
    WEB_SDK_AUTH_MODE: src.WEB_SDK_AUTH_MODE?.trim() || 'embedder-jwt',
  }
  for (const k of PASSTHROUGH) if (src[k] !== undefined) env[k] = src[k]
  return { ...base, staticDir: src.WEB_SDK_EDGE_STATIC_DIR || DEFAULT_STATIC, env }
}
