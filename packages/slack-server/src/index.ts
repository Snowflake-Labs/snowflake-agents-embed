// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import type { Hono } from 'hono'
import { serve } from '@hono/node-server'
import { createCortexHostApp } from '@snowflake-agents-embed/cortex-server/http/app'
import { loadDotEnv } from '@snowflake-agents-embed/cortex-server/config/load-env'
import { parseConfig, type Config } from './config.js'
import { slackCredentialResolver, type SpaMemberCheck } from './lib/auth.js'
import { createMembershipChecker, type MembershipChecker } from './bot/membership.js'
import type { BotDeps } from './bot/deps.js'
import { createDispatcher, type Dispatcher } from './bot/dispatch.js'
import { renderChartPng } from './render/chart.js'
import { registerSlackWebhooks, scheduleInBackground, SLACK_PREFIX, type Schedule } from './routes/webhooks.js'
import { startSocketMode } from './slack/socket.js'
import { createSlackClient } from './slack/web-api.js'
import { serviceCredentialSource } from '@snowflake-agents-embed/cortex-server/snowflake/service-credential'
import { SqlKv } from '@snowflake-agents-embed/cortex-server/snowflake/sql-kv'
import { DurableInstallationStore, EnvInstallationStore } from './state/installation.js'
import { MemoryKv } from './state/memory.js'
import { createStateStore } from './state/store.js'

const SERVER_CSP = [
  "frame-ancestors 'none'",
  "script-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
].join('; ')

const SECURITY_HEADERS = {
  'Content-Security-Policy': SERVER_CSP,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
}

const isSlackWebhook = (path: string) => path.startsWith(SLACK_PREFIX)

/**
 * Production wiring: the SQL state table (dedupe, revocation, threads) when configured, else
 * in-memory (dev / SLACK_SINGLE_REPLICA=1).
 */
export function defaultDeps(config: Config, installations?: EnvInstallationStore): BotDeps {
  const kv = config.stateTable
    ? new SqlKv(config.snowflakeAccount, config.stateTable, serviceCredentialSource({ pat: config.serviceToken }))
    : new MemoryKv()
  const install = { teamId: config.teamId, botToken: config.botToken, botUserId: config.botUserId }
  return {
    config,
    state: createStateStore(kv),
    installations: installations ?? (config.stateTable ? new DurableInstallationStore(install, kv) : new EnvInstallationStore(install)),
    slack: (token) => createSlackClient({ token }),
    renderChart: renderChartPng,
  }
}

/** The SPA's guest / Slack Connect gate, with the workspace bot token (the SPA is single-workspace). */
function spaMember(deps: BotDeps, membership: MembershipChecker): SpaMemberCheck {
  return async (teamId, userId) => {
    const install = await deps.installations.get(teamId)
    return install ? membership.allowed(deps.slack(install.botToken), teamId, userId) : false
  }
}

export interface BuiltApp {
  app: Hono
  dispatcher: Dispatcher
}

export function buildApp(config: Config, given: BotDeps = defaultDeps(config), schedule: Schedule = scheduleInBackground): BuiltApp {
  // One membership cache for the bot and the SPA.
  const membership = given.membership ?? createMembershipChecker(given.config, given.now)
  const deps: BotDeps = { ...given, membership }
  const dispatcher = createDispatcher(deps)
  const app = createCortexHostApp({
    config,
    host: { originApp: 'agents_slack', credentials: slackCredentialResolver(config, spaMember(deps, membership)) },
    allowedOrigins: config.allowedOrigins,
    corsExtraHeaders: ['X-Agents-Session'],
    securityHeaders: SECURITY_HEADERS,
    // Slack retries bursts from a handful of IPs; webhooks get a per-team limit instead (webhooks.ts).
    rateLimitExempt: isSlackWebhook,
    bodyLimitExempt: isSlackWebhook,
    hostRoutes: (a) => registerSlackWebhooks(a, { signingSecret: config.signingSecret, dispatcher, schedule }),
  })
  return { app, dispatcher }
}

/* c8 ignore start */
if (import.meta.url === `file://${process.argv[1]}`) {
  loadDotEnv({ appDir: 'apps/slack' })
  const config = parseConfig()
  const deps = defaultDeps(config)
  const installations = deps.installations as EnvInstallationStore
  if (!config.botUserId) {
    createSlackClient({ token: config.botToken })
      .call<{ user_id?: string }>('auth.test')
      .then((r) => r.user_id && installations.setBotUserId(r.user_id))
      .catch((e) => console.warn(`[slack] auth.test failed: ${e instanceof Error ? e.message : String(e)}`))
  }
  const { app, dispatcher } = buildApp(config, deps)
  serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
    console.log(`agents-slack-app server listening on ${config.host}:${info.port} [${config.authMode}, ${config.transport}]`)
  })
  if (config.transport === 'socket' && config.appToken) {
    startSocketMode({ appClient: createSlackClient({ token: config.appToken }), dispatcher, schedule: scheduleInBackground })
  }
}
/* c8 ignore stop */
