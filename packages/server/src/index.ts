// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import type { Hono } from 'hono'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { parseConfig, type Config } from './config.js'
import { registerTokenRoutes } from './routes/token.js'
import { registerBotRoutes } from './routes/bot.js'
import { forwardedTokenResolver } from './auth/forwarded-token.js'
import { TAB_SECURITY_HEADERS } from './http/security-headers.js'
import { createCortexHostApp } from '@snowflake-agents-embed/cortex-server/http/app'
import { loadDotEnv } from '@snowflake-agents-embed/cortex-server/config/load-env'

const BOT_WEBHOOK = '/api/bot/messages'

/**
 * Builds the composed app without binding a port or serving static assets from
 * disk - split out from the module's top-level script so a test can assert on
 * the route table without also parsing real env vars, opening a socket, or
 * needing packages/tab/dist to exist on disk.
 */
export function buildApp(config: Config): Hono {
  return createCortexHostApp({
    config,
    host: { originApp: 'agents_teams', credentials: forwardedTokenResolver(config.authMode) },
    // Lets the edge-hosted tab frontend call the SPCS API cross-origin.
    allowedOrigins: config.allowedOrigins,
    corsCredentials: true,
    securityHeaders: TAB_SECURITY_HEADERS,
    // Bot Framework calls the webhook server-to-server from a shared Azure egress range with
    // no per-user identity in headers, so bucketing by IP there would throttle every Teams
    // user in the tenant together. BotFrameworkAdapter's own JWT validation gates it, and
    // its route sets a 1 MB body cap.
    rateLimitExempt: (path) => path === BOT_WEBHOOK,
    bodyLimitExempt: (path) => path === BOT_WEBHOOK,
    // Only the Entra token exchange and the Bot Framework webhook stay host-local; every
    // chat/agent/thread route is shared - see packages/cortex-server/src/http/.
    hostRoutes: (app) => {
      registerTokenRoutes(app, config)
      registerBotRoutes(app, config)
    },
  })
}

/* c8 ignore start -- entrypoint side effects, exercised by running the container, not unit tests */
if (import.meta.url === `file://${process.argv[1]}`) {
  loadDotEnv({ appDir: 'apps/teams' })
  const config = parseConfig()
  const app = buildApp(config)

  const tabDistRoot = process.env.TAB_DIST_ROOT ?? 'packages/tab/dist'
  app.get('/tab/*', serveStatic({ root: tabDistRoot, rewriteRequestPath: (p) => p.replace('/tab', '') }))
  app.get('/*', serveStatic({ root: tabDistRoot }))

  serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
    console.log(`agents-teams-app server listening on ${config.host}:${info.port} [${config.authMode}]`)
  })
}
/* c8 ignore stop */
