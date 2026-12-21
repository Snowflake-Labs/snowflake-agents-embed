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
import {
  parseExternalOAuth,
  parseOAuthConfig,
  type ExternalOAuthConfig,
  type OAuthConfig,
} from '@snowflake-agents-embed/cortex-server/config/oauth'

export type { ExternalOAuthConfig, OAuthConfig }

export type AuthMode = 'pat' | 'local-pat' | 'snowflake-oauth' | 'external-oauth' | 'keypair-service'

export const WRITEBACK_KINDS = ['applyFilter', 'clearFilter', 'changeParameter', 'selectMarks'] as const
export type WritebackKind = (typeof WRITEBACK_KINDS)[number]

export interface AdminCeiling {
  allowSummaryData: boolean
  maxSummaryRows: number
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
  tableauSharedSecret?: string
  allowServiceTokenFallback: boolean
  oauth?: OAuthConfig
  externalOauth?: ExternalOAuthConfig
  keypair?: KeypairConfig
  adminCeiling: AdminCeiling
  allowedOrigins: string[]
}

const AUTH_MODES: readonly AuthMode[] = ['pat', 'local-pat', 'snowflake-oauth', 'external-oauth', 'keypair-service']

function truthy(v: string | undefined): boolean {
  return v === 'true' || v === '1'
}

function parseWritebackKinds(raw: string | undefined): WritebackKind[] {
  if (!raw) return [...WRITEBACK_KINDS]
  const parts = raw.split(',').map((s) => s.trim()).filter(Boolean)
  return parts.filter((p): p is WritebackKind => (WRITEBACK_KINDS as readonly string[]).includes(p))
}

function parseAdminCeiling(env: NodeJS.ProcessEnv): AdminCeiling {
  if (env.TABLEAU_ADMIN_CEILING) {
    try {
      const parsed = JSON.parse(env.TABLEAU_ADMIN_CEILING) as Partial<AdminCeiling>
      return {
        allowSummaryData: parsed.allowSummaryData !== false,
        maxSummaryRows: Math.max(1, Math.min(Number(parsed.maxSummaryRows) || 500, 10_000)),
        allowWriteback: parsed.allowWriteback === true,
        writebackKinds: Array.isArray(parsed.writebackKinds)
          ? parsed.writebackKinds.filter((k): k is WritebackKind => (WRITEBACK_KINDS as readonly string[]).includes(k))
          : [...WRITEBACK_KINDS],
      }
    } catch { /* fall through to individual vars */ }
  }
  const maxSummaryRows = Math.max(1, Math.min(parseInt(env.TABLEAU_MAX_SUMMARY_ROWS ?? '500', 10) || 500, 10_000))
  return {
    allowSummaryData: env.TABLEAU_ALLOW_SUMMARY_DATA !== 'false',
    maxSummaryRows,
    allowWriteback: truthy(env.TABLEAU_ALLOW_WRITEBACK),
    writebackKinds: parseWritebackKinds(env.TABLEAU_WRITEBACK_KINDS),
  }
}

export function parseConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const rawMode = env.TABLEAU_AUTH_MODE
  if (!rawMode) {
    throw new Error('Missing required environment variable: TABLEAU_AUTH_MODE')
  }
  if (!AUTH_MODES.includes(rawMode as AuthMode)) {
    throw new Error(
      `Invalid TABLEAU_AUTH_MODE "${rawMode}" — expected 'snowflake-oauth', 'external-oauth', 'keypair-service', 'local-pat', or 'pat'.`,
    )
  }
  const authMode = rawMode as AuthMode
  const insecure = insecureOverride(env)
  const patMode = authMode === 'pat' || authMode === 'local-pat'
  const guard = { label: 'TABLEAU_AUTH_MODE', mode: authMode, insecure: patMode, env }
  assertNotInsecureInProduction({ ...guard, productionHint: "'snowflake-oauth' or 'keypair-service'" })
  if (authMode === 'keypair-service' && !truthy(env.TABLEAU_ALLOW_KEYPAIR) && !insecure) {
    throw new Error('TABLEAU_AUTH_MODE "keypair-service" requires TABLEAU_ALLOW_KEYPAIR=1 (admin opt-in).')
  }

  const host = resolveBindHost({ ...guard, defaultHost: env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1' })
  const base = parseCortexRuntimeConfig(env, {
    forwardsUserTokens: authMode === 'snowflake-oauth' || authMode === 'external-oauth',
  })
  const adminCeiling = parseAdminCeiling(env)

  const oauth = authMode === 'snowflake-oauth' ? parseOAuthConfig(env) : undefined

  const externalOauth = authMode === 'external-oauth' ? parseExternalOAuth(env) : undefined

  let keypair: KeypairConfig | undefined
  if (authMode === 'keypair-service') {
    keypair = {
      user: requireEnv(env, 'SNOWFLAKE_USER'),
      privateKeyPem: requireEnv(env, 'SNOWFLAKE_PRIVATE_KEY'),
    }
  }

  const serviceToken = env.SNOWFLAKE_PAT || undefined
  const tableauSharedSecret = env.TABLEAU_SHARED_SECRET || undefined
  if (authMode === 'keypair-service' && (!tableauSharedSecret || tableauSharedSecret.length < 32)) {
    throw new Error('TABLEAU_SHARED_SECRET must be set and at least 32 characters for keypair-service.')
  }
  if (serviceToken && (!tableauSharedSecret || tableauSharedSecret.length < 32)) {
    throw new Error('TABLEAU_SHARED_SECRET must be set and at least 32 characters when SNOWFLAKE_PAT is set.')
  }

  return {
    ...base,
    authMode,
    host,
    serviceToken,
    tableauSharedSecret,
    allowServiceTokenFallback: truthy(env.TABLEAU_ALLOW_PAT_FALLBACK),
    oauth,
    externalOauth,
    keypair,
    adminCeiling,
    allowedOrigins: parseHttpsOrigins(env.ALLOWED_ORIGIN, 'ALLOWED_ORIGIN'),
    hostPublicConfig: { ...adminCeiling, authMode },
  }
}
