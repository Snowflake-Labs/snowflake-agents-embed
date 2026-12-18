// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { createNodeEdgeApp, type NodeEdge } from '@snowflake-agents-embed/edge-core/node-app'
import { slackSecurityHeaders } from '../pages'
import { createSlackRoute, route, type SlackEdgeDeps, type SlackEdgeEnv } from '../proxy'

export type { NodeEdge } from '@snowflake-agents-embed/edge-core/node-app'

export interface NodeEdgeConfig {
  publicOrigin: string
  distRoot: string
  trustedProxyHops: number
  env: SlackEdgeEnv
  upstreamFetch?: (request: Request) => Promise<Response>
  deps?: SlackEdgeDeps
}

export function createNodeEdge(config: NodeEdgeConfig): Promise<NodeEdge> {
  return createNodeEdgeApp({
    route: config.deps ? createSlackRoute(config.deps) : route,
    env: config.env,
    publicOrigin: config.publicOrigin,
    staticDir: config.distRoot,
    trustedProxyHops: config.trustedProxyHops,
    requireBotVerify: false,
    securityHeaders: slackSecurityHeaders,
    secureRoutedResponses: true,
    reservedPrefixes: ['/link', '/session'],
    missingBuildMessage: 'Slack build missing',
    upstreamFetch: config.upstreamFetch,
  })
}
