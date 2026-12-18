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

export type AuthMode = 'external-oauth' | 'keypair-service' | 'pat' | 'local-pat'

export const WRITEBACK_KINDS = ['navigateToRecord', 'navigateToList', 'openUrl', 'updateField', 'createTask'] as const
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

function filterKinds(list: unknown): WritebackKind[] {
  return Array.isArray(list)
    ? list.filter((k): k is WritebackKind => (WRITEBACK_KINDS as readonly string[]).includes(k))
    : []
}

/** Default-deny: with nothing configured, no write-back kind is allowed. */
export function parseAdminCeiling(env: NodeJS.ProcessEnv): AdminCeiling {
  if (env.SALESFORCE_ADMIN_CEILING) {
    try {
      const p = JSON.parse(env.SALESFORCE_ADMIN_CEILING) as Partial<AdminCeiling>
      return {
        allowRecordContext: p.allowRecordContext !== false,
        allowWriteback: p.allowWriteback === true,
        writebackKinds: p.allowWriteback === true ? filterKinds(p.writebackKinds ?? [...WRITEBACK_KINDS]) : [],
      }
    } catch { /* fall through to individual vars */ }
  }
  const allowWriteback = truthy(env.SALESFORCE_ALLOW_WRITEBACK)
  const raw = env.SALESFORCE_WRITEBACK_KINDS
  const kinds = raw ? filterKinds(raw.split(',').map((s) => s.trim()).filter(Boolean)) : [...WRITEBACK_KINDS]
  return {
    allowRecordContext: env.SALESFORCE_ALLOW_RECORD_CONTEXT !== 'false',
    allowWriteback,
    writebackKinds: allowWriteback ? kinds : [],
  }
}

export function parseConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const rawMode = env.SALESFORCE_AUTH_MODE
  if (!rawMode) throw new Error('Missing required environment variable: SALESFORCE_AUTH_MODE')
  if (!AUTH_MODES.includes(rawMode as AuthMode)) {
    throw new Error(`Invalid SALESFORCE_AUTH_MODE "${rawMode}" - expected 'external-oauth', 'keypair-service', 'pat', or 'local-pat'.`)
  }
  const authMode = rawMode as AuthMode
  const insecure = insecureOverride(env)
  const guard = { label: 'SALESFORCE_AUTH_MODE', mode: authMode, insecure: authMode === 'local-pat', env }
  assertNotInsecureInProduction({ ...guard, productionHint: "'external-oauth' or 'keypair-service'" })
  if (authMode === 'keypair-service' && !truthy(env.SALESFORCE_ALLOW_KEYPAIR) && !insecure) {
    throw new Error('SALESFORCE_AUTH_MODE "keypair-service" requires SALESFORCE_ALLOW_KEYPAIR=1 (admin opt-in).')
  }

  const host = resolveBindHost({ ...guard, defaultHost: env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1' })
  const base = parseCortexRuntimeConfig(env, { forwardsUserTokens: authMode === 'external-oauth' })
  const adminCeiling = parseAdminCeiling(env)

  const keypair: KeypairConfig | undefined = authMode === 'keypair-service'
    ? { user: requireEnv(env, 'SNOWFLAKE_USER'), privateKeyPem: requireEnv(env, 'SNOWFLAKE_PRIVATE_KEY') }
    : undefined

  const serviceToken = env.SNOWFLAKE_PAT || undefined
  const sharedSecret = env.SALESFORCE_SHARED_SECRET || undefined
  const needsSecret = authMode === 'keypair-service' || authMode === 'pat' || !!serviceToken
  if (needsSecret && authMode !== 'local-pat' && (!sharedSecret || sharedSecret.length < 32)) {
    throw new Error('SALESFORCE_SHARED_SECRET must be set and at least 32 characters for pat and keypair-service.')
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
    hostPublicConfig: { ...adminCeiling, authMode },
  }
}
