// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The Slack edge env, its auth modes and its origin allowlist (this edge, EDGE_PUBLIC_URL and
// ALLOWED_ORIGIN, a comma-separated list of bare https origins).
import { normalizeOrigin, type SpcsProxyEnv } from '@snowflake-agents-embed/edge-core/api-proxy'
import type { KvLike } from '@snowflake-agents-embed/edge-core/account-link'
import type { RateLimitBinding } from '@snowflake-agents-embed/edge-core/rate-limit'

export interface SlackEdgeEnv extends SpcsProxyEnv {
  /** snowflake-oauth (default), external-oauth, pat, keypair-service or local-pat. */
  SLACK_AUTH_MODE?: string
  SLACK_SIGNING_SECRET?: string
  /** Sign in with Slack (OIDC) client. */
  SLACK_CLIENT_ID?: string
  SLACK_CLIENT_SECRET?: string
  /** The one workspace the SPA admits; also the `team` hint on the Slack authorize URL. */
  SLACK_TEAM_ID?: string
  /** Service modes: sent upstream as X-Agents-Session. */
  SLACK_SHARED_SECRET?: string
  /** Browser-facing origin of this edge; the base for every redirect URI. */
  EDGE_PUBLIC_URL?: string
  EDGE_SESSION_SECRET?: string
  BOT_LINK_SECRET?: string
  BOT_LINKS?: KvLike
  /** Workers rate-limit bindings (wrangler.jsonc); without them the limits are counted in memory. */
  RATE_LIMIT_WEBHOOK?: RateLimitBinding
  RATE_LIMIT_API?: RateLimitBinding
  /** snowflake-oauth: the CUSTOM OAuth client the link is made with. */
  SNOWFLAKE_ACCOUNT_URL?: string
  SNOWFLAKE_OAUTH_CLIENT_ID?: string
  SNOWFLAKE_OAUTH_CLIENT_SECRET?: string
  /** Default `refresh_token`; add e.g. `session:role:ANALYST`. */
  SNOWFLAKE_OAUTH_SCOPE?: string
  /** external-oauth: the Entra app the link is made with. */
  EXTERNAL_OAUTH_TENANT_ID?: string
  EXTERNAL_OAUTH_CLIENT_ID?: string
  EXTERNAL_OAUTH_CLIENT_SECRET?: string
  EXTERNAL_OAUTH_SCOPE?: string
}

export type SlackAuthMode = 'snowflake-oauth' | 'external-oauth' | 'pat' | 'keypair-service' | 'local-pat'

export function authMode(env: Pick<SlackEdgeEnv, 'SLACK_AUTH_MODE'>): SlackAuthMode | null {
  const m = env.SLACK_AUTH_MODE?.trim() || 'snowflake-oauth'
  return ['snowflake-oauth', 'external-oauth', 'pat', 'keypair-service', 'local-pat'].includes(m)
    ? (m as SlackAuthMode)
    : null
}

/** The per-user modes need a link; the service modes share one Snowflake identity. */
export function isPerUser(mode: SlackAuthMode): boolean {
  return mode === 'snowflake-oauth' || mode === 'external-oauth'
}

export function configuredOrigins(env: Pick<SlackEdgeEnv, 'ALLOWED_ORIGIN' | 'EDGE_PUBLIC_URL'>): string[] {
  return [env.EDGE_PUBLIC_URL ?? '', ...(env.ALLOWED_ORIGIN ?? '').split(',')]
    .map((v) => normalizeOrigin(v.trim()))
    .filter((v): v is string => v !== null)
}

export function isAllowedOrigin(origin: string, requestUrl: URL, env: SlackEdgeEnv): boolean {
  return origin === requestUrl.origin || configuredOrigins(env).includes(origin)
}

/** The origin redirect URIs are built on: EDGE_PUBLIC_URL, else the request's own. */
export function publicBase(env: SlackEdgeEnv, requestUrl: URL): string {
  return normalizeOrigin(env.EDGE_PUBLIC_URL?.trim() ?? '') ?? requestUrl.origin
}

export const json = (body: unknown, status: number, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } })

export const misconfigured = (key: string) => json({ error: `Proxy misconfigured: missing ${key}` }, 500)
