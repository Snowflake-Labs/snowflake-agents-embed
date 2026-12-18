// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The router answers every path (assets included), so edge-core's own SPA fallback never runs and
// the /embed/ allowlist in assets.ts is the same as on the Worker.
import { createNodeEdgeApp, type NodeEdge } from '@snowflake-agents-embed/edge-core/node-app'
import { serveAsset } from '../assets'
import { sapCsp } from '../csp'
import { route, type SapEdgeEnv } from '../proxy'
import { dirAssetFetcher } from './static'

export { clientIpFrom, rebuildRequest, type NodeEdge } from '@snowflake-agents-embed/edge-core/node-app'

export interface NodeEdgeConfig {
  publicOrigin: string
  /** The assembled asset directory: embed/ (the SPA). */
  staticDir: string
  trustedProxyHops: number
  env: SapEdgeEnv
  upstreamFetch?: (request: Request) => Promise<Response>
}

export async function createNodeEdge(config: NodeEdgeConfig): Promise<NodeEdge> {
  const assets = await dirAssetFetcher(config.staticDir)
  return createNodeEdgeApp({
    route: (request, env, rt) => route(request, env, rt) ?? serveAsset(request, assets),
    env: config.env,
    publicOrigin: config.publicOrigin,
    staticDir: config.staticDir,
    trustedProxyHops: config.trustedProxyHops,
    requireBotVerify: false,
    securityHeaders: (request) => sapCsp(request, config.env),
    secureRoutedResponses: true,
    reservedPrefixes: ['/session', '/.well-known'],
    missingBuildMessage: 'sap edge assets not built',
    upstreamFetch: config.upstreamFetch,
  })
}
