// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// /embed/* may be framed by the allow-listed ServiceNow instances only; every other path by nothing.
import { buildSecurityHeaders, validSources } from '@snowflake-agents-embed/edge-core/security-headers'
import { canonicalizePath } from '@snowflake-agents-embed/edge-core/path'
import { configuredParentOrigins, type ServiceNowEdgeEnv } from './origin'

export function isEmbedPath(pathname: string): boolean {
  return pathname === '/embed' || pathname.startsWith('/embed/')
}

/** ALLOWED_ORIGIN (plus localhost in dev); SERVICENOW_FRAME_ANCESTORS replaces it only when every source is valid. */
export function frameAncestors(env: ServiceNowEdgeEnv): string {
  const sources = configuredParentOrigins(env)
  if (env.SERVICENOW_ALLOW_LOCALHOST_ORIGIN === '1') sources.push('http://localhost:*', 'http://127.0.0.1:*')
  const fallback = sources.length ? sources.join(' ') : "'none'"
  return env.SERVICENOW_FRAME_ANCESTORS ? validSources(env.SERVICENOW_FRAME_ANCESTORS, fallback) : fallback
}

export function servicenowCsp(request: Request, env: ServiceNowEdgeEnv): Record<string, string> {
  const pathname = canonicalizePath(new URL(request.url).pathname)
  const embed = pathname !== null && isEmbedPath(pathname)
  return buildSecurityHeaders({ frameAncestors: embed ? frameAncestors(env) : "'none'" })
}
