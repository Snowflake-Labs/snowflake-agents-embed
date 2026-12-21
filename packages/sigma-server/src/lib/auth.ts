import { safeEqual } from '@snowflake-agents-embed/cortex-server/crypto/safe-equal'
import type { Context } from 'hono'
import type { SnowflakeCredential } from '@snowflake-agents-embed/cortex-server/snowflake/credential'
import { signSnowflakeKeyPairJwt } from '@snowflake-agents-embed/cortex-server/snowflake/credential'
import type { CredentialFailure, SnowflakeCredentialResolver } from '@snowflake-agents-embed/cortex-server/host/credentialResolver'
import type { Config } from '../config.js'
import { getSession, handleKeyFor } from '@snowflake-agents-embed/cortex-server/auth/oauth-broker'

export type AuthResult = SnowflakeCredential | CredentialFailure

export function isAuthFailure(v: AuthResult): v is CredentialFailure {
  return 'error' in v
}

export function looksLikeJwt(value: string): boolean {
  const parts = value.split('.')
  return parts.length === 3 && parts.every((p) => p.length > 0)
}

function sessionOk(c: Context, config: Config): boolean {
  if (!config.sigmaSharedSecret) return true
  return safeEqual(c.req.header('X-Agents-Session'), config.sigmaSharedSecret)
}

export function resolveAuth(c: Context, config: Config): AuthResult {
  const forwarded = c.req.header('X-User-Access-Token')?.trim()
  if (forwarded) {
    if (config.authMode === 'snowflake-oauth' || config.authMode === 'external-oauth') {
      const session = getSession(handleKeyFor(forwarded))
      if (!session || session.accessTokenExpiresAt <= Date.now()) return { error: 'Unauthorized', status: 401 }
      return { token: session.accessToken, tokenType: 'OAUTH' }
    }
    // A browser-held PAT is a loopback dev convenience only; service modes use the service credential.
    if (config.authMode !== 'local-pat' || looksLikeJwt(forwarded)) return { error: 'Unauthorized', status: 401 }
    return { token: forwarded, tokenType: 'PROGRAMMATIC_ACCESS_TOKEN' }
  }

  if ((config.authMode === 'snowflake-oauth' || config.authMode === 'external-oauth') && !config.allowServiceTokenFallback) {
    return { error: 'Unauthorized', status: 401 }
  }

  if (!sessionOk(c, config)) return { error: 'Unauthorized', status: 401 }

  if (config.serviceToken) {
    return { token: config.serviceToken, tokenType: 'PROGRAMMATIC_ACCESS_TOKEN' }
  }
  return { error: 'Unauthorized', status: 401 }
}

export function sigmaCredentialResolver(config: Config): SnowflakeCredentialResolver {
  return {
    async resolve(c: Context) {
      if (config.authMode === 'keypair-service') {
        if (!sessionOk(c, config) || !config.keypair) return { error: 'Unauthorized', status: 401 }
        const token = await signSnowflakeKeyPairJwt({
          account: config.snowflakeAccount,
          user: config.keypair.user,
          privateKeyPem: config.keypair.privateKeyPem,
        })
        return { token, tokenType: 'KEYPAIR_JWT' }
      }
      return resolveAuth(c, config)
    },
  }
}
