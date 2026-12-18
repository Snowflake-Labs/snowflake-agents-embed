import type { Context } from 'hono'
import { safeEqual } from '@snowflake-agents-embed/cortex-server/crypto/safe-equal'
import { signSnowflakeKeyPairJwt } from '@snowflake-agents-embed/cortex-server/snowflake/credential'
import { getSession, handleKeyFor } from '@snowflake-agents-embed/cortex-server/auth/oauth-broker'
import type { CredentialFailure, SnowflakeCredentialResolver } from '@snowflake-agents-embed/cortex-server/host/credentialResolver'
import type { Config } from '../config.js'

const UNAUTHORIZED: CredentialFailure = { error: 'Unauthorized', status: 401 }

export function looksLikeJwt(value: string): boolean {
  const parts = value.split('.')
  return parts.length === 3 && parts.every((p) => p.length > 0)
}

function sessionOk(c: Context, config: Config): boolean {
  if (!config.sharedSecret) return config.authMode === 'local-pat'
  return safeEqual(c.req.header('X-Agents-Session'), config.sharedSecret)
}

/**
 * external-oauth forwards the ServiceNow-signed JWT (Snowflake External OAuth verifies it);
 * snowflake-oauth forwards a broker handle; service modes need the edge-only shared secret.
 */
export function servicenowCredentialResolver(config: Config): SnowflakeCredentialResolver {
  return {
    async resolve(c: Context) {
      const forwarded = c.req.header('X-User-Access-Token')?.trim()

      if (config.authMode === 'external-oauth') {
        if (!forwarded || !looksLikeJwt(forwarded)) return UNAUTHORIZED
        return { token: forwarded, tokenType: 'OAUTH' }
      }

      if (config.authMode === 'snowflake-oauth') {
        if (!forwarded) return UNAUTHORIZED
        const session = getSession(handleKeyFor(forwarded))
        if (!session || session.accessTokenExpiresAt <= Date.now()) return UNAUTHORIZED
        return { token: session.accessToken, tokenType: 'OAUTH' }
      }

      if (config.authMode === 'local-pat' && forwarded && !looksLikeJwt(forwarded)) {
        return { token: forwarded, tokenType: 'PROGRAMMATIC_ACCESS_TOKEN' }
      }

      if (!sessionOk(c, config)) return UNAUTHORIZED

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
