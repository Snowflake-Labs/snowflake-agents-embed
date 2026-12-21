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
import { parseWritebackCeilingEnv, type WritebackCeiling } from '@snowflake-agents-embed/cortex-server/config/writeback'

export type AuthMode = 'external-oauth' | 'keypair-service' | 'pat' | 'local-pat'

/** Every `jira-action` kind; the admin ceiling narrows it and each project's settings narrow it again. */
export const WRITEBACK_KINDS = [
  'addComment',
  'updateFields',
  'createIssue',
  'linkIssues',
  'transitionIssue',
  'openIssue',
  'searchJql',
] as const
export type WritebackKind = (typeof WRITEBACK_KINDS)[number]

/** The kinds the comment bot may run; navigation has no meaning in a comment. */
export const BOT_WRITEBACK_KINDS = ['addComment', 'updateFields', 'createIssue', 'linkIssues', 'transitionIssue'] as const
export type BotWritebackKind = (typeof BOT_WRITEBACK_KINDS)[number]

export interface AdminCeiling extends WritebackCeiling {
  /** Whether the SPA may send the issue (or gadget JQL results) as context. Default on. */
  allowIssueContext: boolean
}

export interface KeypairConfig {
  user: string
  privateKeyPem: string
}

/** JSM portal customers: one restricted keypair identity and one agent (JIRA_PORTAL_AUTH_MODE=keypair-service). */
export interface PortalConfig {
  keypair: KeypairConfig
  agentFqn: string
}

export interface Config extends CortexRuntimeConfig {
  authMode: AuthMode
  host: string
  serviceToken?: string
  /** X-Agents-Session from the edge; required in every mode but local-pat. */
  sharedSecret?: string
  keypair?: KeypairConfig
  adminCeiling: AdminCeiling
  allowedOrigins: string[]
  /** JIRA_STATE_TABLE: dedupe and thread links across replicas and restarts. */
  stateTable?: string
  /** JIRA_SINGLE_REPLICA=1: the admin accepts in-memory state (lost on restart, wrong with >1 replica). */
  singleReplica: boolean
  /** The comment prefix that asks the bot; the edge filters on the same value. */
  botTrigger: string
  /** JIRA_BOT_WRITEBACK_KINDS: what the bot may run, narrowed again by the ceiling and each project's settings. */
  botWritebackKinds: BotWritebackKind[]
  /** Local e2e only: accept a loopback Jira API base from the edge. Refused in production. */
  allowTestJiraApi: boolean
  /** Set only when the portal is on; otherwise portal requests are refused. */
  portal?: PortalConfig
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_$]*$/

/** The state table is interpolated into SQL (identifiers cannot be bound), so only plain identifiers pass. */
export function parseStateTable(raw: string | undefined): string | undefined {
  const t = raw?.trim()
  if (!t) return undefined
  const parts = t.split('.')
  if (parts.length > 3 || !parts.every((p) => IDENT.test(p))) {
    throw new Error('JIRA_STATE_TABLE must be an unquoted identifier: [DB.][SCHEMA.]TABLE (letters, digits, _ and $).')
  }
  return t
}

const FQN = /^[A-Za-z_][\w$]*\.[A-Za-z_][\w$]*\.[A-Za-z_][\w$]*$/

function parsePortal(env: NodeJS.ProcessEnv): PortalConfig | undefined {
  const mode = env.JIRA_PORTAL_AUTH_MODE?.trim() || 'off'
  if (mode === 'off') return undefined
  if (mode !== 'keypair-service') throw new Error(`Invalid JIRA_PORTAL_AUTH_MODE "${mode}" - expected 'off' or 'keypair-service'.`)
  const agentFqn = requireEnv(env, 'JIRA_PORTAL_AGENT_FQN').trim()
  if (!FQN.test(agentFqn)) throw new Error('JIRA_PORTAL_AGENT_FQN must be DATABASE.SCHEMA.NAME.')
  return {
    keypair: { user: requireEnv(env, 'JIRA_PORTAL_SNOWFLAKE_USER'), privateKeyPem: requireEnv(env, 'JIRA_PORTAL_SNOWFLAKE_PRIVATE_KEY') },
    agentFqn,
  }
}

const AUTH_MODES: readonly AuthMode[] = ['external-oauth', 'keypair-service', 'pat', 'local-pat']
const MIN_SECRET = 32

const truthy = (v: string | undefined) => v === 'true' || v === '1'

/** Default-deny: with nothing configured, no write-back kind is allowed. */
export function parseAdminCeiling(env: NodeJS.ProcessEnv): AdminCeiling {
  return {
    ...parseWritebackCeilingEnv('JIRA', WRITEBACK_KINDS, env),
    allowIssueContext: env.JIRA_ALLOW_ISSUE_CONTEXT !== 'false',
  }
}

export function parseConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const rawMode = env.JIRA_AUTH_MODE || 'external-oauth'
  if (!AUTH_MODES.includes(rawMode as AuthMode)) {
    throw new Error(`Invalid JIRA_AUTH_MODE "${rawMode}" - expected 'external-oauth', 'keypair-service', 'pat', or 'local-pat'.`)
  }
  const authMode = rawMode as AuthMode
  const insecure = insecureOverride(env)
  const guard = { label: 'JIRA_AUTH_MODE', mode: authMode, insecure: authMode === 'local-pat', env }
  assertNotInsecureInProduction({ ...guard, productionHint: "'external-oauth' or 'keypair-service'" })
  if (authMode === 'keypair-service' && !truthy(env.JIRA_ALLOW_KEYPAIR) && !insecure) {
    throw new Error('JIRA_AUTH_MODE "keypair-service" requires JIRA_ALLOW_KEYPAIR=1 (admin opt-in).')
  }

  const host = resolveBindHost({ ...guard, defaultHost: env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1' })
  const base = parseCortexRuntimeConfig(env, { forwardsUserTokens: authMode === 'external-oauth' })
  const adminCeiling = parseAdminCeiling(env)

  const keypair: KeypairConfig | undefined = authMode === 'keypair-service'
    ? { user: requireEnv(env, 'SNOWFLAKE_USER'), privateKeyPem: requireEnv(env, 'SNOWFLAKE_PRIVATE_KEY') }
    : undefined

  // The edge sends it on every forward, so it gates every mode, including external-oauth.
  const sharedSecret = env.JIRA_SHARED_SECRET || undefined
  if (authMode !== 'local-pat' && (!sharedSecret || sharedSecret.length < MIN_SECRET)) {
    throw new Error(`JIRA_SHARED_SECRET must be set and at least ${MIN_SECRET} characters.`)
  }

  const production = env.NODE_ENV === 'production'
  const stateTable = parseStateTable(env.JIRA_STATE_TABLE)
  const singleReplica = truthy(env.JIRA_SINGLE_REPLICA)
  if (production && !stateTable && !singleReplica) {
    throw new Error('JIRA_STATE_TABLE is required when NODE_ENV=production (comment dedupe and thread links must survive restarts); set JIRA_SINGLE_REPLICA=1 to accept in-memory state.')
  }
  const allowTestJiraApi = truthy(env.JIRA_ALLOW_TEST_JIRA_API)
  if (allowTestJiraApi && production) throw new Error('JIRA_ALLOW_TEST_JIRA_API is refused when NODE_ENV=production.')
  const portal = parsePortal(env)
  const botKinds = (env.JIRA_BOT_WRITEBACK_KINDS ?? '').split(',').map((k) => k.trim())
  const botWritebackKinds = BOT_WRITEBACK_KINDS.filter((k) => botKinds.includes(k))

  return {
    ...base,
    authMode,
    host,
    serviceToken: env.SNOWFLAKE_PAT || undefined,
    sharedSecret,
    keypair,
    adminCeiling,
    allowedOrigins: parseHttpsOrigins(env.ALLOWED_ORIGIN, 'ALLOWED_ORIGIN'),
    stateTable,
    singleReplica,
    botTrigger: env.JIRA_BOT_TRIGGER?.trim() || '/snowflake',
    botWritebackKinds,
    allowTestJiraApi,
    ...(portal ? { portal } : {}),
    hostPublicConfig: { ...adminCeiling, authMode, perUserHistory: authMode === 'external-oauth', ...(portal ? { portalAgentFqn: portal.agentFqn } : {}) },
  }
}
