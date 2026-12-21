// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The Sigma edge env and its origin allowlist: this edge, ALLOWED_ORIGIN (comma-separated
// bare https origins), and localhost when SIGMA_ALLOW_LOCALHOST_ORIGIN=1 (dev only).
import { normalizeOrigin, type SpcsProxyEnv } from '@snowflake-agents-embed/edge-core/api-proxy'

export interface SigmaEdgeEnv extends SpcsProxyEnv {
  SIGMA_FRAME_ANCESTORS?: string
  SIGMA_SHARED_SECRET?: string
  SIGMA_AUTH_MODE?: string
  /** Dev only: also accept http(s)://localhost and 127.0.0.1 origins. */
  SIGMA_ALLOW_LOCALHOST_ORIGIN?: string
  /** Key for the X-Edge-Session handle minted by /session/*. */
  EDGE_SESSION_SECRET?: string
  /** `required` (default) or `optional`: whether /api calls without an edge session are refused. */
  SIGMA_EDGE_SESSION?: string
}

export function configuredOrigins(env: Pick<SigmaEdgeEnv, 'ALLOWED_ORIGIN'>): string[] {
  return (env.ALLOWED_ORIGIN ?? '')
    .split(',')
    .map((v) => normalizeOrigin(v.trim()))
    .filter((v): v is string => v !== null)
}

export function isAllowedOrigin(origin: string, requestUrl: URL, env: SigmaEdgeEnv): boolean {
  if (origin === requestUrl.origin) return true
  if (configuredOrigins(env).includes(origin)) return true
  if (env.SIGMA_ALLOW_LOCALHOST_ORIGIN !== '1') return false
  try {
    const u = new URL(origin)
    return (u.hostname === 'localhost' || u.hostname === '127.0.0.1') && u.origin === origin
  } catch {
    return false
  }
}
