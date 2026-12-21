// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { mkdir } from 'node:fs/promises'
import { serve } from '@hono/node-server'
import { createNodeEdge } from './app'
import { loadNodeConfig } from './config'

process.umask(0o077)

const cfg = loadNodeConfig(process.env)
await mkdir(cfg.distRoot, { recursive: true })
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
  (info) => console.log(`salesforce-edge listening on ${info.address}:${info.port} for ${cfg.publicOrigin}`),
)

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    console.log(`${sig} received, shutting down`)
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(1), 10_000).unref()
  })
}
