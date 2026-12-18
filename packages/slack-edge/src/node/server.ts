// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { serve } from '@hono/node-server'
import { openSqliteKv } from '@snowflake-agents-embed/edge-core/sqlite-kv'
import { authMode, isPerUser } from '../env'
import { createNodeEdge } from './app'
import { loadNodeConfig } from './config'

process.umask(0o077)

const cfg = loadNodeConfig(process.env)
const kv = isPerUser(authMode(cfg.env) ?? 'snowflake-oauth') ? openSqliteKv({ dir: cfg.dataDir }) : undefined
if (kv) cfg.env.BOT_LINKS = kv
const edge = await createNodeEdge({
  publicOrigin: cfg.publicOrigin,
  distRoot: cfg.distRoot,
  trustedProxyHops: cfg.trustedProxyHops,
  env: cfg.env,
})

const server = serve(
  {
    port: cfg.port,
    hostname: cfg.host,
    fetch: (request: Request, bindings: { incoming: { socket: { remoteAddress?: string } } }) =>
      edge.handle(request, bindings?.incoming?.socket?.remoteAddress ?? null),
  },
  (info) => console.log(`slack-edge listening on ${info.address}:${info.port} for ${cfg.publicOrigin}`),
)

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    console.log(`${sig} received, shutting down`)
    server.close(() => {
      kv?.close()
      process.exit(0)
    })
    setTimeout(() => process.exit(1), 10_000).unref()
  })
}
