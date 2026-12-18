// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Cloudflare Worker entry: the Slack edge router, then the SPA's static assets. Every response,
// routed or static, carries the security headers; the Slack signature check runs in every topology.
import { createWorkerApp, type AssetFetcher } from '@snowflake-agents-embed/edge-core/worker-app'
import { createWorkerRuntime } from '@snowflake-agents-embed/edge-core/worker-runtime'
import type { EdgeRuntime } from '@snowflake-agents-embed/edge-core/runtime'
import { route, type SlackEdgeEnv } from '../proxy'
import { slackSecurityHeaders } from '../pages'

export interface WorkerEnv extends SlackEdgeEnv {
  ASSETS: AssetFetcher
  SPCS_UPSTREAM?: string
  SPCS_VPC?: AssetFetcher
}

export function workerRuntime(env: WorkerEnv): EdgeRuntime {
  return createWorkerRuntime(env, { requireBotVerify: false })
}

export default createWorkerApp<WorkerEnv>({
  route,
  requireBotVerify: false,
  healthz: true,
  securityHeaders: (request) => slackSecurityHeaders(request),
})
