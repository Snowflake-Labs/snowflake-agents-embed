import {
  parseCortexRuntimeConfig,
  type CortexRuntimeConfig,
} from '@snowflake-agents-embed/cortex-server/config/runtime'

export type AuthMode = 'entra-sso' | 'pat' | 'local-pat'

export const WRITEBACK_KINDS = ['applyFilter', 'clearFilter', 'changeParameter', 'selectMarks', 'openUrl'] as const
export type WritebackKind = (typeof WRITEBACK_KINDS)[number]

export interface AdminCeiling {
  allowSummaryData: boolean
  maxSummaryRows: number
  allowWriteback: boolean
  writebackKinds: WritebackKind[]
}

export interface Config extends CortexRuntimeConfig {
  authMode: AuthMode
  host: string
  adminCeiling: AdminCeiling
}

const AUTH_MODES: readonly AuthMode[] = ['entra-sso', 'pat', 'local-pat']

function truthy(v: string | undefined): boolean {
  return v === 'true' || v === '1'
}

function onlyKnownKinds(list: unknown[]): WritebackKind[] {
  return list.map(String).filter((k): k is WritebackKind => (WRITEBACK_KINDS as readonly string[]).includes(k))
}

function clampRows(v: unknown): number {
  return Math.max(1, Math.min(Math.trunc(Number(v)) || 500, 10_000))
}

function parseAdminCeiling(env: NodeJS.ProcessEnv): AdminCeiling {
  if (env.POWERBI_ADMIN_CEILING) {
    try {
      const parsed = JSON.parse(env.POWERBI_ADMIN_CEILING) as Partial<AdminCeiling>
      return {
        allowSummaryData: parsed.allowSummaryData !== false,
        maxSummaryRows: clampRows(parsed.maxSummaryRows),
        allowWriteback: parsed.allowWriteback === true,
        writebackKinds: Array.isArray(parsed.writebackKinds) ? onlyKnownKinds(parsed.writebackKinds) : [...WRITEBACK_KINDS],
      }
    } catch { /* fall through to individual vars */ }
  }
  return {
    allowSummaryData: env.POWERBI_ALLOW_SUMMARY_DATA !== 'false',
    maxSummaryRows: clampRows(env.POWERBI_MAX_SUMMARY_ROWS),
    allowWriteback: truthy(env.POWERBI_ALLOW_WRITEBACK),
    writebackKinds: env.POWERBI_WRITEBACK_KINDS
      ? onlyKnownKinds(env.POWERBI_WRITEBACK_KINDS.split(',').map((s) => s.trim()).filter(Boolean))
      : [...WRITEBACK_KINDS],
  }
}

export function parseConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const rawMode = env.POWERBI_AUTH_MODE
  if (!rawMode) throw new Error('Missing required environment variable: POWERBI_AUTH_MODE')
  if (!AUTH_MODES.includes(rawMode as AuthMode)) {
    throw new Error(`Invalid POWERBI_AUTH_MODE "${rawMode}" — expected 'entra-sso', 'pat', or 'local-pat'.`)
  }
  const authMode = rawMode as AuthMode
  const insecure = env.ALLOW_INSECURE_AUTH_MODE === '1'
  if (authMode !== 'entra-sso' && env.NODE_ENV === 'production' && !insecure) {
    throw new Error(
      `POWERBI_AUTH_MODE "${authMode}" is not allowed when NODE_ENV=production. Use 'entra-sso', ` +
        'or set ALLOW_INSECURE_AUTH_MODE=1 for a throwaway local container.',
    )
  }

  const host = env.HOST || (env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1')
  const adminCeiling = parseAdminCeiling(env)
  return {
    ...parseCortexRuntimeConfig(env),
    authMode,
    host,
    adminCeiling,
    hostPublicConfig: { ...adminCeiling },
  }
}
