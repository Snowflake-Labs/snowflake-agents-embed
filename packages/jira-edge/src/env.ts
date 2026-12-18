// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The Jira edge env, its auth modes and the origin allowlist. The SPA runs in a Forge Custom UI iframe
// on an Atlassian CDN origin and calls /api directly; ALLOWED_ORIGIN lists that origin (comma-separated
// bare https origins). /session/forge and /api/jira/events are called by Forge itself and carry no Origin.
import { normalizeOrigin, type SpcsProxyEnv } from '@snowflake-agents-embed/edge-core/api-proxy'
import type { JiraFitEnv } from './forge-fit'

export const AUTH_MODES = ['external-oauth', 'keypair-service', 'pat', 'local-pat'] as const
export type JiraAuthMode = (typeof AUTH_MODES)[number]

export interface JiraEdgeEnv extends SpcsProxyEnv, JiraFitEnv {
  /** `external-oauth` (default), `keypair-service`, `pat` or `local-pat`. */
  JIRA_AUTH_MODE?: string
  /** Sent upstream as X-Agents-Session on every forward; the server trusts X-Jira-* only alongside it. */
  JIRA_SHARED_SECRET?: string
  /** Key for the X-Edge-Session handle minted by /session/forge. */
  EDGE_SESSION_SECRET?: string
  /** external-oauth: the edge is the EXTERNAL_OAUTH (TYPE = CUSTOM) issuer. */
  JIRA_OAUTH_ISSUER?: string
  /** The Snowflake account URL, in EXTERNAL_OAUTH_AUDIENCE_LIST. */
  JIRA_OAUTH_AUDIENCE?: string
  /** The role in the session:role scope; the integration's allowed-roles list should hold only it. */
  JIRA_OAUTH_ROLE?: string
  JIRA_OAUTH_KEY_ID?: string
  /** PKCS#8 PEM, single line with literal \n allowed. */
  JIRA_OAUTH_PRIVATE_KEY?: string
  /** The previous key during a rotation: published in the JWKS, never used to sign. */
  JIRA_OAUTH_PREVIOUS_KEY_ID?: string
  JIRA_OAUTH_PREVIOUS_PRIVATE_KEY?: string
  /** JSON object accountId -> LOGIN_NAME, checked before the email lookup (hidden emails, service users). */
  JIRA_USER_MAP?: string
  /** `keypair-service` turns on JSM portal sessions (the server holds the portal identity); default `off`. */
  JIRA_PORTAL_AUTH_MODE?: string
  /** A comment starting with this asks the bot (default /snowflake); an @mention of the app always does. */
  JIRA_BOT_TRIGGER?: string
  /** Dev only: also accept http(s)://localhost and 127.0.0.1 origins. */
  JIRA_ALLOW_LOCALHOST_ORIGIN?: string
}

export function authMode(env: Pick<JiraEdgeEnv, 'JIRA_AUTH_MODE'>): JiraAuthMode | null {
  const mode = env.JIRA_AUTH_MODE?.trim() || 'external-oauth'
  return (AUTH_MODES as readonly string[]).includes(mode) ? (mode as JiraAuthMode) : null
}

export function portalEnabled(env: Pick<JiraEdgeEnv, 'JIRA_PORTAL_AUTH_MODE'>): boolean {
  return env.JIRA_PORTAL_AUTH_MODE?.trim() === 'keypair-service'
}

export function configuredOrigins(env: Pick<JiraEdgeEnv, 'ALLOWED_ORIGIN'>): string[] {
  return (env.ALLOWED_ORIGIN ?? '')
    .split(',')
    .map((v) => normalizeOrigin(v.trim()))
    .filter((v): v is string => v !== null)
}

export function isAllowedOrigin(origin: string, env: JiraEdgeEnv): boolean {
  if (origin === 'null') return false
  if (configuredOrigins(env).includes(origin)) return true
  if (env.JIRA_ALLOW_LOCALHOST_ORIGIN !== '1') return false
  try {
    const u = new URL(origin)
    return (u.hostname === 'localhost' || u.hostname === '127.0.0.1') && u.origin === origin
  } catch {
    return false
  }
}

export const json = (body: unknown, status: number, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } })

export const misconfigured = (what: string) => json({ error: `Proxy misconfigured: ${what}` }, 500)
