// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { createNodeEdgeApp, type NodeEdge } from '@snowflake-agents-embed/edge-core/node-app'
import { sigmaCsp } from '../csp'
import { route, type SigmaEdgeEnv } from '../proxy'

export { clientIpFrom, rebuildRequest, type NodeEdge } from '@snowflake-agents-embed/edge-core/node-app'

export interface NodeEdgeConfig {
  publicOrigin: string
  distRoot: string
  trustedProxyHops: number
  env: SigmaEdgeEnv
  upstreamFetch?: (request: Request) => Promise<Response>
}

export function createNodeEdge(config: NodeEdgeConfig): Promise<NodeEdge> {
  return createNodeEdgeApp({
    route,
    env: config.env,
    publicOrigin: config.publicOrigin,
    staticDir: config.distRoot,
    trustedProxyHops: config.trustedProxyHops,
    requireBotVerify: false,
    securityHeaders: () => sigmaCsp(config.env.SIGMA_FRAME_ANCESTORS),
    secureRoutedResponses: true,
    reservedPrefixes: ['/oauth'],
    missingBuildMessage: 'Sigma build missing',
    upstreamFetch: config.upstreamFetch,
  })
}
