// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// /embed/* may be framed by the allow-listed parent origins only; every other path by nothing.
import { buildSecurityHeaders } from '@snowflake-agents-embed/edge-core/security-headers'
import { canonicalizePath } from '@snowflake-agents-embed/edge-core/path'
import { configuredEmbedOrigins, type WebSdkEdgeEnv } from './origin'

export function isEmbedPath(pathname: string): boolean {
  return pathname === '/embed' || pathname.startsWith('/embed/')
}

export function frameAncestors(env: WebSdkEdgeEnv): string {
  const sources = configuredEmbedOrigins(env)
  if (env.WEB_SDK_ALLOW_LOCALHOST_ORIGIN === '1') sources.push('http://localhost:*', 'http://127.0.0.1:*')
  return sources.length ? sources.join(' ') : "'none'"
}

export function webSdkCsp(request: Request, env: WebSdkEdgeEnv): Record<string, string> {
  const pathname = canonicalizePath(new URL(request.url).pathname)
  const embed = pathname !== null && isEmbedPath(pathname)
  return buildSecurityHeaders({ frameAncestors: embed ? frameAncestors(env) : "'none'" })
}
