// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import {
  parseCortexRuntimeConfig,
  requireEnv,
  type CortexRuntimeConfig,
} from '@snowflake-agents-embed/cortex-server/config/runtime'
import {
  assertNotInsecureInProduction,
  insecureOverride,
  parseHttpsOrigins,
  resolveBindHost,
} from '@snowflake-agents-embed/cortex-server/config/guards'
import { parseTenants, type Tenants } from './tenants.js'

export type AuthMode = 'embedder-jwt' | 'oidc' | 'keypair-service' | 'pat' | 'local-pat'

const AUTH_MODES: readonly AuthMode[] = ['embedder-jwt', 'oidc', 'keypair-service', 'pat', 'local-pat']
const USER_TOKEN_MODES: readonly AuthMode[] = ['embedder-jwt', 'oidc']

// Mirrors @snowflake-agents/web-sdk/protocol; the server does not depend on the published client.
const BUILTIN_ACTIONS = ['navigate', 'openUrl', 'setFilter']
const CUSTOM_ACTION = /^custom:[a-z][\w-]{0,31}$/

export interface KeypairConfig {
  user: string
  privateKeyPem: string
}

export interface Config extends CortexRuntimeConfig {
  authMode: AuthMode
  host: string
  serviceToken?: string
  sharedSecret?: string
  keypair?: KeypairConfig
  /** Action kinds the admin allows; the embedder's allowedActions can only narrow it. Empty by default. */
  actionCeiling: string[]
  allowPageContext: boolean
  tenants?: Tenants
  tenantClaim: string
  /** The edge origin(s); the SPA is same-origin with the edge. */
  allowedOrigins: string[]
}

function truthy(v: string | undefined): boolean {
  return v === 'true' || v === '1'
}

export function isUserTokenMode(mode: AuthMode): boolean {
  return USER_TOKEN_MODES.includes(mode)
}

/** Default-deny: unset means no action kind. Unknown kinds fail boot instead of being dropped quietly. */
export function parseActionCeiling(raw: string | undefined): string[] {
  const kinds = (raw ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  for (const k of kinds) {
    if (!BUILTIN_ACTIONS.includes(k) && !CUSTOM_ACTION.test(k)) {
      throw new Error(`WEB_SDK_ACTION_CEILING: unknown action kind "${k}" (expected ${BUILTIN_ACTIONS.join(', ')} or custom:<name>).`)
    }
  }
  return [...new Set(kinds)]
}

export function parseConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const rawMode = env.WEB_SDK_AUTH_MODE
  if (!rawMode) throw new Error('Missing required environment variable: WEB_SDK_AUTH_MODE')
  if (!AUTH_MODES.includes(rawMode as AuthMode)) {
    throw new Error(`Invalid WEB_SDK_AUTH_MODE "${rawMode}" - expected ${AUTH_MODES.map((m) => `'${m}'`).join(', ')}.`)
  }
  const authMode = rawMode as AuthMode
  const insecure = insecureOverride(env)
  const guard = { label: 'WEB_SDK_AUTH_MODE', mode: authMode, insecure: authMode === 'local-pat', env }
  assertNotInsecureInProduction({ ...guard, productionHint: "'embedder-jwt' or 'oidc'" })
  if (authMode === 'keypair-service' && !truthy(env.WEB_SDK_ALLOW_KEYPAIR) && !insecure) {
    throw new Error('WEB_SDK_AUTH_MODE "keypair-service" requires WEB_SDK_ALLOW_KEYPAIR=1 (admin opt-in).')
  }

  const host = resolveBindHost({ ...guard, defaultHost: env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1' })
  const base = parseCortexRuntimeConfig(env, { forwardsUserTokens: isUserTokenMode(authMode) })

  const keypair: KeypairConfig | undefined = authMode === 'keypair-service'
    ? { user: requireEnv(env, 'SNOWFLAKE_USER'), privateKeyPem: requireEnv(env, 'SNOWFLAKE_PRIVATE_KEY') }
    : undefined

  const serviceToken = env.SNOWFLAKE_PAT || undefined
  const sharedSecret = env.WEB_SDK_SHARED_SECRET || undefined
  const needsSecret = authMode === 'keypair-service' || authMode === 'pat' || !!serviceToken
  if (needsSecret && authMode !== 'local-pat' && (!sharedSecret || sharedSecret.length < 32)) {
    throw new Error('WEB_SDK_SHARED_SECRET must be set and at least 32 characters for pat and keypair-service.')
  }

  const tenants = parseTenants(env.WEB_SDK_TENANTS)
  if (tenants && !isUserTokenMode(authMode)) {
    throw new Error('WEB_SDK_TENANTS needs a per-user mode (embedder-jwt or oidc); service modes have no tenant claim.')
  }
  const tenantClaim = env.WEB_SDK_TENANT_CLAIM || 'tenant'
  if (!/^[\w:./-]{1,128}$/.test(tenantClaim)) throw new Error('WEB_SDK_TENANT_CLAIM is not a valid claim name.')

  const actionCeiling = parseActionCeiling(env.WEB_SDK_ACTION_CEILING)
  const allowPageContext = env.WEB_SDK_ALLOW_PAGE_CONTEXT !== 'false'

  return {
    ...base,
    authMode,
    host,
    serviceToken,
    sharedSecret,
    keypair,
    actionCeiling,
    allowPageContext,
    tenants,
    tenantClaim,
    allowedOrigins: parseHttpsOrigins(env.ALLOWED_ORIGIN, 'ALLOWED_ORIGIN'),
    // allowWriteback/writebackKinds are the chat-core admin-ceiling shape the SPA's fence reads.
    hostPublicConfig: {
      authMode,
      actionCeiling,
      allowWriteback: actionCeiling.length > 0,
      writebackKinds: actionCeiling,
      allowPageContext,
      perUserHistory: isUserTokenMode(authMode),
    },
  }
}
