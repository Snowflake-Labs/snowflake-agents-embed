// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import type { Context } from 'hono'
import { safeEqual } from '@snowflake-agents-embed/cortex-server/crypto/safe-equal'
import type { SnowflakeCredential } from '@snowflake-agents-embed/cortex-server/snowflake/credential'
import type { SnowflakeCredentialResolver } from '@snowflake-agents-embed/cortex-server/host/credentialResolver'
import { keypairCredentialSource } from '@snowflake-agents-embed/cortex-server/host/keypair-source'
import type { Config } from '../config.js'

/** The single shared Snowflake identity of the three service modes (undefined in per-user modes). */
export function serviceCredential(config: Config): (() => Promise<SnowflakeCredential>) | undefined {
  if (config.authMode === 'keypair-service') {
    return keypairCredentialSource({ account: config.snowflakeAccount, keypair: config.keypair })
  }
  if ((config.authMode === 'pat' || config.authMode === 'local-pat') && config.serviceToken) {
    const cred: SnowflakeCredential = { token: config.serviceToken, tokenType: 'PROGRAMMATIC_ACCESS_TOKEN' }
    return async () => cred
  }
  return undefined
}

/** The edge-only X-Agents-Session: without it, no forwarded identity header is trusted. */
export function fromEdge(config: Config, presented: string | null | undefined): boolean {
  if (!config.sharedSecret) return false
  return safeEqual(presented ?? undefined, config.sharedSecret)
}

/** Whether a signed-in Slack user may use the SPA (membership.ts: no guests, no Slack Connect users). */
export type SpaMemberCheck = (teamId: string, userId: string) => Promise<boolean>

/**
 * The SPA's /api/* credential, only behind X-Agents-Session. Per-user modes: the token the edge
 * attached after the link lookup. Service modes: the service credential. With `member`, the edge's
 * X-Slack-Team / X-Slack-User (from the sealed session) must name a full member of the workspace.
 */
export function slackCredentialResolver(config: Config, member?: SpaMemberCheck): SnowflakeCredentialResolver {
  const service = serviceCredential(config)
  return {
    async resolve(c: Context) {
      if (!fromEdge(config, c.req.header('X-Agents-Session'))) return { error: 'Unauthorized', status: 401 }
      if (member) {
        const t = c.req.header('X-Slack-Team')?.trim()
        const u = c.req.header('X-Slack-User')?.trim()
        if (!t || !u) return { error: 'Unauthorized', status: 401 }
        if ((config.teamId && t !== config.teamId) || !(await member(t, u))) return { error: 'not_a_member', status: 403 }
      }
      if (config.perUser) {
        const token = c.req.header('X-User-Access-Token')?.trim()
        return token ? { token, tokenType: 'OAUTH' } : { error: 'Unauthorized', status: 401 }
      }
      if (!service) return { error: 'Unauthorized', status: 401 }
      return service()
    },
  }
}

export type TurnIdentity =
  | { kind: 'credential'; cred: SnowflakeCredential }
  /**
   * Per-user mode with no usable identity: `signInUrl` is set when the edge sent a link code;
   * `transient` when the user is linked but the IdP refresh failed (ask them to retry).
   */
  | { kind: 'sign-in'; signInUrl?: string; transient?: true }

/**
 * The Snowflake identity for a webhook turn, read before the ack (headers are gone after). The
 * per-user headers count only beside X-Agents-Session, so a request that reached the server
 * without the edge (Slack-signed but replayed, or Socket Mode) never carries a user token.
 */
export async function turnIdentity(config: Config, headers: Headers, service = serviceCredential(config)): Promise<TurnIdentity> {
  if (!config.perUser) {
    if (!service) throw new Error(`No service credential for SLACK_AUTH_MODE "${config.authMode}"`)
    return { kind: 'credential', cred: await service() }
  }
  if (!fromEdge(config, headers.get('X-Agents-Session'))) return { kind: 'sign-in' }
  if (headers.get('X-Link-Transient') === '1') return { kind: 'sign-in', transient: true }
  const token = headers.get('X-User-Access-Token')?.trim()
  if (token) return { kind: 'credential', cred: { token, tokenType: 'OAUTH' } }
  const code = headers.get('X-Link-Code')?.trim()
  if (code && config.edgePublicUrl && /^[A-Za-z0-9._~-]{1,2048}$/.test(code)) {
    return { kind: 'sign-in', signInUrl: `${config.edgePublicUrl}/link/start?code=${encodeURIComponent(code)}` }
  }
  return { kind: 'sign-in' }
}
