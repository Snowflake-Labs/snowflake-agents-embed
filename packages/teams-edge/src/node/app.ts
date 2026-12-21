// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Self-hosted edge: the same core router as the Worker, on Node (edge-core/node-app).
// The bot Connector JWT is always verified here (requireBotVerify), like the VPC Worker.

import { createNodeEdgeApp, type NodeEdge } from '@snowflake-agents-embed/edge-core/node-app'
import { route, type EdgeEnv } from '../core/router'
import { TEAMS_TAB_SECURITY_HEADERS } from '../core/security-headers'

export { clientIpFrom, rebuildRequest, type NodeEdge } from '@snowflake-agents-embed/edge-core/node-app'

export interface NodeEdgeConfig {
  /** Browser-facing origin, e.g. https://edge.example.com. No path. */
  publicOrigin: string
  /** Built tab (packages/tab/dist). */
  tabDistRoot: string
  /** How many reverse proxies in front of this process append to X-Forwarded-For. */
  trustedProxyHops: number
  env: EdgeEnv
  upstreamFetch?: (request: Request) => Promise<Response>
}

export function createNodeEdge(config: NodeEdgeConfig): Promise<NodeEdge> {
  return createNodeEdgeApp({
    route,
    env: config.env,
    publicOrigin: config.publicOrigin,
    staticDir: config.tabDistRoot,
    trustedProxyHops: config.trustedProxyHops,
    requireBotVerify: true,
    // The Worker serves these from tab/public/_headers on static assets only; match it.
    securityHeaders: () => TEAMS_TAB_SECURITY_HEADERS,
    reservedPrefixes: ['/token'],
    missingBuildMessage: 'Tab build missing',
    upstreamFetch: config.upstreamFetch,
  })
}
