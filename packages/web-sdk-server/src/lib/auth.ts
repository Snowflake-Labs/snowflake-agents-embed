// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import type { Context } from 'hono'
import { safeEqual } from '@snowflake-agents-embed/cortex-server/crypto/safe-equal'
import { signSnowflakeKeyPairJwt } from '@snowflake-agents-embed/cortex-server/snowflake/credential'
import type { CredentialFailure, SnowflakeCredentialResolver } from '@snowflake-agents-embed/cortex-server/host/credentialResolver'
import { isUserTokenMode, type Config } from '../config.js'
import { hasTenantRole, jwtPayload } from '../tenants.js'

const UNAUTHORIZED: CredentialFailure = { error: 'Unauthorized', status: 401 }
const WRONG_TENANT: CredentialFailure = { error: 'This token is not valid for a configured tenant.', status: 403 }

export function looksLikeJwt(value: string): boolean {
  const parts = value.split('.')
  return parts.length === 3 && parts.every((p) => p.length > 0)
}

function sessionOk(c: Context, config: Config): boolean {
  if (!config.sharedSecret) return config.authMode === 'local-pat'
  return safeEqual(c.req.header('X-Agents-Session'), config.sharedSecret)
}

export function webSdkCredentialResolver(config: Config): SnowflakeCredentialResolver {
  return {
    async resolve(c: Context) {
      const forwarded = c.req.header('X-User-Access-Token')?.trim()

      if (isUserTokenMode(config.authMode)) {
        if (!forwarded || !looksLikeJwt(forwarded)) return UNAUTHORIZED
        if (!config.tenants) return { token: forwarded, tokenType: 'OAUTH' }
        // The claim is read unverified: Snowflake verifies this same token on every call it is used for,
        // so a forged claim cannot reach data. The edge's X-Agents-Tenant must agree with it.
        const payload = jwtPayload(forwarded)
        const name = payload?.[config.tenantClaim]
        const tenant = typeof name === 'string' && Object.hasOwn(config.tenants, name) ? config.tenants[name] : undefined
        if (!payload || !tenant || !hasTenantRole(payload, tenant.role)) return WRONG_TENANT
        const asserted = c.req.header('X-Agents-Tenant')
        if (asserted !== undefined && asserted !== name) return WRONG_TENANT
        return { token: forwarded, tokenType: 'OAUTH', agentAllowList: tenant.agents }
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
