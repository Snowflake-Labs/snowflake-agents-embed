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
import { parseWritebackCeilingEnv, type WritebackCeiling } from '@snowflake-agents-embed/cortex-server/config/writeback'

export type AuthMode = 'snowflake-oauth' | 'external-oauth' | 'keypair-service' | 'pat' | 'local-pat'
export type Transport = 'http' | 'socket'

/** Every `slack-action` kind the bot can run; the admin ceiling narrows it. */
export const WRITEBACK_KINDS = ['postMessage', 'scheduleMessage', 'createCanvas', 'openUrl'] as const
export type WritebackKind = (typeof WRITEBACK_KINDS)[number]

export interface KeypairConfig {
  user: string
  privateKeyPem: string
}

export interface Config extends CortexRuntimeConfig {
  authMode: AuthMode
  /** True when each Slack user brings their own Snowflake token (via the edge link store). */
  perUser: boolean
  host: string
  transport: Transport
  signingSecret?: string
  appToken?: string
  botToken: string
  botUserId?: string
  /** Single-workspace v1: events from any other team are dropped. Required in production. */
  teamId?: string
  channelAdmins: string[]
  stateTable?: string
  /** SLACK_SINGLE_REPLICA=1: the admin accepts in-memory state (lost on restart, wrong with >1 replica). */
  singleReplica: boolean
  edgePublicUrl?: string
  shareSigningSecret?: string
  /** Edge-to-server binding: the edge sends it as X-Agents-Session; forwarded identity headers need it. */
  sharedSecret: string
  serviceToken?: string
  keypair?: KeypairConfig
  allowedOrigins: string[]
  /** Admin ceiling (SLACK_ALLOW_WRITEBACK, SLACK_WRITEBACK_KINDS); a channel or DM opts in under it. */
  writeback: WritebackCeiling
  /** Channels postMessage/scheduleMessage may target besides the current conversation. */
  writebackChannels: string[]
  /** SLACK_ALLOW_GUESTS=1: single- and multi-channel guests may use the bot (default refused). */
  allowGuests: boolean
  /** SLACK_ALLOW_EXTERNAL_USERS=1: Slack Connect users from other organizations may use it (default refused). */
  allowExternalUsers: boolean
}

const AUTH_MODES: readonly AuthMode[] = ['snowflake-oauth', 'external-oauth', 'keypair-service', 'pat', 'local-pat']
const IDENT = /^[A-Za-z_][A-Za-z0-9_$]*$/

function truthy(v: string | undefined): boolean {
  return v === 'true' || v === '1'
}

function csv(v: string | undefined): string[] {
  return (v ?? '').split(',').map((s) => s.trim()).filter(Boolean)
}

/** The state table is interpolated into SQL (identifiers cannot be bound), so only plain identifiers pass. */
export function parseStateTable(raw: string | undefined): string | undefined {
  const t = raw?.trim()
  if (!t) return undefined
  const parts = t.split('.')
  if (parts.length < 1 || parts.length > 3 || !parts.every((p) => IDENT.test(p))) {
    throw new Error('SLACK_STATE_TABLE must be an unquoted identifier: [DB.][SCHEMA.]TABLE (letters, digits, _ and $).')
  }
  return t
}

function parseEdgeUrl(raw: string | undefined): string | undefined {
  const v = raw?.trim().replace(/\/$/, '')
  if (!v) return undefined
  let u: URL
  try { u = new URL(v) } catch { throw new Error('EDGE_PUBLIC_URL is not a valid URL.') }
  if (u.protocol !== 'https:' || u.origin !== v) throw new Error('EDGE_PUBLIC_URL must be a bare https origin (no path).')
  return v
}

function requireSecret(value: string | undefined, label: string, why: string): string {
  if (!value || value.length < 32) throw new Error(`${label} must be set and at least 32 characters ${why}.`)
  return value
}

export function parseConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const rawMode = env.SLACK_AUTH_MODE || 'snowflake-oauth'
  if (!AUTH_MODES.includes(rawMode as AuthMode)) {
    throw new Error(
      `Invalid SLACK_AUTH_MODE "${rawMode}" — expected 'snowflake-oauth', 'external-oauth', 'keypair-service', 'pat', or 'local-pat'.`,
    )
  }
  const authMode = rawMode as AuthMode
  const insecure = insecureOverride(env)
  const guard = { label: 'SLACK_AUTH_MODE', mode: authMode, insecure: authMode === 'local-pat', env }
  assertNotInsecureInProduction({ ...guard, productionHint: "'snowflake-oauth', 'external-oauth', 'keypair-service' or 'pat'" })
  if (authMode === 'keypair-service' && !truthy(env.SLACK_ALLOW_KEYPAIR) && !insecure) {
    throw new Error('SLACK_AUTH_MODE "keypair-service" requires SLACK_ALLOW_KEYPAIR=1 (admin opt-in).')
  }
  const perUser = authMode === 'snowflake-oauth' || authMode === 'external-oauth'

  const rawTransport = env.SLACK_TRANSPORT || 'http'
  if (rawTransport !== 'http' && rawTransport !== 'socket') {
    throw new Error(`Invalid SLACK_TRANSPORT "${rawTransport}" — expected 'http' or 'socket'.`)
  }
  const transport = rawTransport as Transport
  if (transport === 'socket') {
    if (env.NODE_ENV === 'production') throw new Error('SLACK_TRANSPORT "socket" is for local dev only and is refused when NODE_ENV=production.')
    // Socket Mode bypasses the edge, so there is no account link to supply a per-user token.
    if (perUser) throw new Error('SLACK_TRANSPORT "socket" needs a service auth mode (local-pat, pat or keypair-service); per-user modes need the edge.')
  }
  const appToken = transport === 'socket' ? requireEnv(env, 'SLACK_APP_TOKEN') : undefined
  if (appToken && !appToken.startsWith('xapp-')) throw new Error('SLACK_APP_TOKEN must be an app-level token (xapp-…).')
  const signingSecret = transport === 'http' ? requireEnv(env, 'SLACK_SIGNING_SECRET') : env.SLACK_SIGNING_SECRET || undefined
  const botToken = requireEnv(env, 'SLACK_BOT_TOKEN')
  if (!botToken.startsWith('xoxb-')) throw new Error('SLACK_BOT_TOKEN must be a bot token (xoxb-…).')

  const host = resolveBindHost({ ...guard, defaultHost: env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1' })
  const base = parseCortexRuntimeConfig(env, { forwardsUserTokens: perUser })

  const edgePublicUrl = parseEdgeUrl(env.EDGE_PUBLIC_URL)
  if (perUser && !edgePublicUrl) throw new Error(`EDGE_PUBLIC_URL is required for SLACK_AUTH_MODE "${authMode}" (the sign-in link points at the edge).`)

  let keypair: KeypairConfig | undefined
  if (authMode === 'keypair-service') {
    keypair = { user: requireEnv(env, 'SNOWFLAKE_USER'), privateKeyPem: requireEnv(env, 'SNOWFLAKE_PRIVATE_KEY') }
  }
  const serviceToken = env.SNOWFLAKE_PAT || undefined
  if (authMode === 'pat' || authMode === 'local-pat') requireEnv(env, 'SNOWFLAKE_PAT')

  // X-Agents-Session (edge-only) gates the service credential and every forwarded identity header
  // (X-User-Access-Token, X-Link-Code), so a caller that reaches the container directly gets nothing.
  const sharedSecret = requireSecret(env.SLACK_SHARED_SECRET || undefined, 'SLACK_SHARED_SECRET', '(the edge sends it as X-Agents-Session)')

  const production = env.NODE_ENV === 'production'
  const teamId = env.SLACK_TEAM_ID?.trim() || undefined
  if (production && !teamId) throw new Error('SLACK_TEAM_ID is required when NODE_ENV=production (events from other workspaces are dropped).')
  if (teamId && !/^[TE][A-Z0-9]{1,20}$/.test(teamId)) throw new Error('SLACK_TEAM_ID must be a Slack team id (T… or E…).')
  const stateTable = parseStateTable(env.SLACK_STATE_TABLE)
  const singleReplica = truthy(env.SLACK_SINGLE_REPLICA)
  if (production && !stateTable && !singleReplica) {
    throw new Error('SLACK_STATE_TABLE is required when NODE_ENV=production (dedupe and revocation must survive restarts); set SLACK_SINGLE_REPLICA=1 to accept in-memory state.')
  }

  const writebackChannels = csv(env.SLACK_WRITEBACK_CHANNELS)
  if (writebackChannels.some((c) => !/^[CG][A-Z0-9]{2,20}$/.test(c))) {
    throw new Error('SLACK_WRITEBACK_CHANNELS must be channel ids (C… or G…), comma-separated.')
  }

  const allowedOrigins = env.ALLOWED_ORIGIN
    ? parseHttpsOrigins(env.ALLOWED_ORIGIN, 'ALLOWED_ORIGIN')
    : edgePublicUrl ? [edgePublicUrl] : []

  return {
    ...base,
    authMode,
    perUser,
    host,
    transport,
    signingSecret,
    appToken,
    botToken,
    botUserId: env.SLACK_BOT_USER_ID || undefined,
    teamId,
    channelAdmins: csv(env.SLACK_CHANNEL_ADMINS),
    stateTable,
    singleReplica,
    edgePublicUrl,
    shareSigningSecret: env.SHARE_SIGNING_SECRET || undefined,
    sharedSecret,
    serviceToken,
    keypair,
    allowedOrigins,
    writeback: parseWritebackCeilingEnv('SLACK', WRITEBACK_KINDS, env),
    writebackChannels,
    allowGuests: truthy(env.SLACK_ALLOW_GUESTS),
    allowExternalUsers: truthy(env.SLACK_ALLOW_EXTERNAL_USERS),
    hostPublicConfig: { authMode, perUserHistory: perUser },
  }
}
