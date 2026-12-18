import type { Hono } from 'hono'
import { serve } from '@hono/node-server'
import { parseConfig, type Config } from './config.js'
import { jiraCredentialResolver, serviceCredential } from './lib/auth.js'
import { createCortexHostApp } from '@snowflake-agents-embed/cortex-server/http/app'
import { loadDotEnv } from '@snowflake-agents-embed/cortex-server/config/load-env'
import { SqlKv } from '@snowflake-agents-embed/cortex-server/snowflake/sql-kv'
import { serviceCredentialSource } from '@snowflake-agents-embed/cortex-server/snowflake/service-credential'
import { runTurn, type BotDeps } from './bot/turn.js'
import { createJiraClient } from './jira/rest.js'
import { registerPortalGuard } from './portal.js'
import { renderChartPng } from './render/chart.js'
import { EVENTS_PATH, registerJiraEvents, scheduleInBackground, type Schedule } from './routes/events.js'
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

const isEvents = (path: string) => path === EVENTS_PATH

export function defaultDeps(config: Config): BotDeps {
  const kv = config.stateTable
    ? new SqlKv(config.snowflakeAccount, config.stateTable, serviceCredentialSource({ pat: config.serviceToken }))
    : new MemoryKv()
  return {
    config,
    state: createStateStore(kv),
    jira: (apiBase, appToken) => createJiraClient(apiBase, appToken),
    serviceCredential: serviceCredential(config),
    renderChart: renderChartPng,
  }
}

export function buildApp(config: Config, deps: BotDeps = defaultDeps(config), schedule: Schedule = scheduleInBackground): Hono {
  return createCortexHostApp({
    config,
    host: { originApp: 'agents_jira', credentials: jiraCredentialResolver(config) },
    allowedOrigins: config.allowedOrigins,
    corsExtraHeaders: ['X-Agents-Session'],
    securityHeaders: SECURITY_HEADERS,
    // Every comment event comes from the edge's few IPs; the edge filters them before they get here.
    rateLimitExempt: isEvents,
    hostMiddleware: (app) => registerPortalGuard(app, { config, state: deps.state }),
    hostRoutes: (app) => registerJiraEvents(app, { config, state: deps.state, runTurn: (input) => runTurn(deps, input), schedule }),
  })
}

/* c8 ignore start */
if (import.meta.url === `file://${process.argv[1]}`) {
  loadDotEnv({ appDir: 'apps/jira' })
  const config = parseConfig()
  const app = buildApp(config)
  serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
    console.log(`agents-jira-app server listening on ${config.host}:${info.port} [${config.authMode}]`)
  })
}
/* c8 ignore stop */
