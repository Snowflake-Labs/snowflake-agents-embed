// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { createNodeEdgeApp, type NodeEdge } from '@snowflake-agents-embed/edge-core/node-app'
import { salesforceCsp } from '../csp'
import { route, type SalesforceEdgeEnv } from '../proxy'

export { clientIpFrom, rebuildRequest, type NodeEdge } from '@snowflake-agents-embed/edge-core/node-app'

export interface NodeEdgeConfig {
  publicOrigin: string
  /** An existing, empty directory: non-API paths answer 500 "no pages". */
  distRoot: string
  trustedProxyHops: number
  env: SalesforceEdgeEnv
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
    securityHeaders: () => salesforceCsp(),
    secureRoutedResponses: true,
    reservedPrefixes: ['/session'],
    missingBuildMessage: 'Salesforce edge serves no pages',
    upstreamFetch: config.upstreamFetch,
  })
}
