// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The Tableau edge env and its origin allowlist: this edge, ALLOWED_ORIGIN (comma-separated
// bare https origins), and localhost when TABLEAU_ALLOW_LOCALHOST_ORIGIN=1 (dev only).
import { normalizeOrigin, type SpcsProxyEnv } from '@snowflake-agents-embed/edge-core/api-proxy'

export interface TableauEdgeEnv extends SpcsProxyEnv {
  TABLEAU_FRAME_ANCESTORS?: string
  TABLEAU_SHARED_SECRET?: string
  TABLEAU_AUTH_MODE?: string
  /** Dev only: also accept http(s)://localhost and 127.0.0.1 origins. */
  TABLEAU_ALLOW_LOCALHOST_ORIGIN?: string
  /** Key for the X-Edge-Session handle minted by /session/*. */
  EDGE_SESSION_SECRET?: string
  /** `optional` (default) or `required`: whether /api calls without an edge session are refused. */
  TABLEAU_EDGE_SESSION?: string
}

export function configuredOrigins(env: Pick<TableauEdgeEnv, 'ALLOWED_ORIGIN'>): string[] {
  return (env.ALLOWED_ORIGIN ?? '')
    .split(',')
    .map((v) => normalizeOrigin(v.trim()))
    .filter((v): v is string => v !== null)
}

export function isAllowedOrigin(origin: string, requestUrl: URL, env: TableauEdgeEnv): boolean {
  if (origin === requestUrl.origin) return true
  if (configuredOrigins(env).includes(origin)) return true
  if (env.TABLEAU_ALLOW_LOCALHOST_ORIGIN !== '1') return false
  try {
    const u = new URL(origin)
    return (u.hostname === 'localhost' || u.hostname === '127.0.0.1') && u.origin === origin
  } catch {
    return false
  }
}
