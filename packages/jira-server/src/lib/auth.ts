import type { Context } from 'hono'
import { safeEqual } from '@snowflake-agents-embed/cortex-server/crypto/safe-equal'
import { signSnowflakeKeyPairJwt } from '@snowflake-agents-embed/cortex-server/snowflake/credential'
import type { CredentialFailure, SnowflakeCredentialResolver } from '@snowflake-agents-embed/cortex-server/host/credentialResolver'
import { keypairCredentialSource } from '@snowflake-agents-embed/cortex-server/host/keypair-source'
import type { SnowflakeCredential } from '@snowflake-agents-embed/cortex-server/snowflake/credential'
import type { Config } from '../config.js'

const UNAUTHORIZED: CredentialFailure = { error: 'Unauthorized', status: 401 }

export function looksLikeJwt(value: string): boolean {
  const parts = value.split('.')
  return parts.length === 3 && parts.every((p) => p.length > 0)
}

/** Only the edge knows JIRA_SHARED_SECRET; a request without it never reached SPCS through the edge. */
export function fromEdgeHeader(presented: string | undefined, config: Config): boolean {
  if (!config.sharedSecret) return config.authMode === 'local-pat'
  return safeEqual(presented, config.sharedSecret)
}

export function fromEdge(c: Context, config: Config): boolean {
  return fromEdgeHeader(c.req.header('X-Agents-Session'), config)
}

/** The single shared Snowflake identity of the service modes (undefined in external-oauth). */
export function serviceCredential(config: Config): (() => Promise<SnowflakeCredential>) | undefined {
  if (config.authMode === 'keypair-service' && config.keypair) {
    return keypairCredentialSource({ account: config.snowflakeAccount, keypair: config.keypair })
  }
  if ((config.authMode === 'pat' || config.authMode === 'local-pat') && config.serviceToken) {
    const cred: SnowflakeCredential = { token: config.serviceToken, tokenType: 'PROGRAMMATIC_ACCESS_TOKEN' }
    return async () => cred
  }
  return undefined
}

/** The edge marks JSM portal sessions; trusted only alongside X-Agents-Session. */
export function isPortal(c: Context, config: Config): boolean {
  return c.req.header('X-Jira-Portal') === '1' && fromEdge(c, config)
}

export function jiraCredentialResolver(config: Config): SnowflakeCredentialResolver {
  const portal = config.portal ? keypairCredentialSource({ account: config.snowflakeAccount, keypair: config.portal.keypair }) : undefined
  return {
    async resolve(c: Context) {
      const forwarded = c.req.header('X-User-Access-Token')?.trim()
      if (c.req.header('X-Jira-Portal') !== undefined) {
        // A portal customer never runs as a Jira user or the main service identity.
        return isPortal(c, config) && portal ? portal() : UNAUTHORIZED
      }

      if (config.authMode === 'local-pat' && forwarded && !looksLikeJwt(forwarded)) {
        return { token: forwarded, tokenType: 'PROGRAMMATIC_ACCESS_TOKEN' }
      }
      if (!fromEdge(c, config)) return UNAUTHORIZED

      if (config.authMode === 'external-oauth') {
        // The edge-signed External OAuth JWT; Snowflake verifies it on every call.
        if (!forwarded || !looksLikeJwt(forwarded)) return UNAUTHORIZED
        return { token: forwarded, tokenType: 'OAUTH' }
      }

      if (config.authMode === 'keypair-service') {
        if (!config.keypair) return UNAUTHORIZED
        const token = await signSnowflakeKeyPairJwt({
          account: config.snowflakeAccount,
          user: config.keypair.user,
          privateKeyPem: config.keypair.privateKeyPem,
        })
        return { token, tokenType: 'KEYPAIR_JWT' }
      }

      if (config.serviceToken) return { token: config.serviceToken, tokenType: 'PROGRAMMATIC_ACCESS_TOKEN' }
      return UNAUTHORIZED
    },
  }
}
