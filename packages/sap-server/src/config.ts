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
import { parseWritebackCeilingEnv } from '@snowflake-agents-embed/cortex-server/config/writeback'

export type AuthMode = 'external-oauth' | 'keypair-service' | 'pat' | 'local-pat'

export const WRITEBACK_KINDS = [
  'openApp', 'openUrl', 'setFilter', 'addNote', 'updateField', 'createDraft',
] as const
export type WritebackKind = (typeof WRITEBACK_KINDS)[number]

export interface AdminCeiling {
  allowRecordContext: boolean
  allowWriteback: boolean
  writebackKinds: WritebackKind[]
}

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
  adminCeiling: AdminCeiling
  allowedOrigins: string[]
}

const AUTH_MODES: readonly AuthMode[] = ['external-oauth', 'keypair-service', 'pat', 'local-pat']

function truthy(v: string | undefined): boolean {
  return v === 'true' || v === '1'
}

/** Default-deny: with nothing configured, no write-back kind is allowed. */
export function parseAdminCeiling(env: NodeJS.ProcessEnv): AdminCeiling {
  const { allowWriteback, writebackKinds } = parseWritebackCeilingEnv('SAP', WRITEBACK_KINDS, env)
  return {
    allowRecordContext: env.SAP_ALLOW_RECORD_CONTEXT !== 'false',
    allowWriteback,
    writebackKinds: writebackKinds as WritebackKind[],
  }
}

export function parseConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const rawMode = env.SAP_AUTH_MODE
  if (!rawMode) throw new Error('Missing required environment variable: SAP_AUTH_MODE')
  if (!AUTH_MODES.includes(rawMode as AuthMode)) {
    throw new Error(
      `Invalid SAP_AUTH_MODE "${rawMode}" - expected 'external-oauth', 'keypair-service', 'pat', or 'local-pat'.`,
    )
  }
  const authMode = rawMode as AuthMode
  const insecure = insecureOverride(env)
  const guard = { label: 'SAP_AUTH_MODE', mode: authMode, insecure: authMode === 'local-pat', env }
  assertNotInsecureInProduction({ ...guard, productionHint: "'external-oauth' or 'keypair-service'" })
  if (authMode === 'keypair-service' && !truthy(env.SAP_ALLOW_KEYPAIR) && !insecure) {
    throw new Error('SAP_AUTH_MODE "keypair-service" requires SAP_ALLOW_KEYPAIR=1 (admin opt-in).')
  }

  const host = resolveBindHost({ ...guard, defaultHost: env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1' })
  const perUser = authMode === 'external-oauth'
  const base = parseCortexRuntimeConfig(env, { forwardsUserTokens: perUser })
  const adminCeiling = parseAdminCeiling(env)

  const keypair: KeypairConfig | undefined = authMode === 'keypair-service'
    ? { user: requireEnv(env, 'SNOWFLAKE_USER'), privateKeyPem: requireEnv(env, 'SNOWFLAKE_PRIVATE_KEY') }
    : undefined

  const serviceToken = env.SNOWFLAKE_PAT || undefined
  const sharedSecret = env.SAP_SHARED_SECRET || undefined
  const needsSecret = authMode === 'keypair-service' || authMode === 'pat' || !!serviceToken
  if (needsSecret && authMode !== 'local-pat' && (!sharedSecret || sharedSecret.length < 32)) {
    throw new Error('SAP_SHARED_SECRET must be set and at least 32 characters for pat and keypair-service.')
  }

  return {
    ...base,
    authMode,
    host,
    serviceToken,
    sharedSecret,
    keypair,
    adminCeiling,
    allowedOrigins: parseHttpsOrigins(env.ALLOWED_ORIGIN, 'ALLOWED_ORIGIN'),
    hostPublicConfig: { ...adminCeiling, authMode, perUserHistory: perUser },
  }
}
