// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { createNodeEdgeApp, type NodeEdge } from '@snowflake-agents-embed/edge-core/node-app'
import { tableauCsp } from '../csp'
import { route, type TableauEdgeEnv } from '../proxy'

export { clientIpFrom, rebuildRequest, type NodeEdge } from '@snowflake-agents-embed/edge-core/node-app'

export interface NodeEdgeConfig {
  publicOrigin: string
  distRoot: string
  trustedProxyHops: number
  env: TableauEdgeEnv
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
    securityHeaders: (request) => tableauCsp(config.env.TABLEAU_FRAME_ANCESTORS, request.headers.get('user-agent')),
    secureRoutedResponses: true,
    reservedPrefixes: ['/oauth'],
    missingBuildMessage: 'Tableau build missing',
    upstreamFetch: config.upstreamFetch,
  })
}
