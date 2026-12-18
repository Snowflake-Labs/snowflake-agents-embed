// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Cloudflare Worker entry: the Sigma edge router, then the extension's static assets. Every
// response, routed or static, carries the CSP; Workers assets have no _headers here.
import { createWorkerApp, type AssetFetcher } from '@snowflake-agents-embed/edge-core/worker-app'
import { createWorkerRuntime } from '@snowflake-agents-embed/edge-core/worker-runtime'
import type { EdgeRuntime } from '@snowflake-agents-embed/edge-core/runtime'
import { route, type SigmaEdgeEnv } from '../proxy'
import { sigmaCsp } from '../csp'

export interface WorkerEnv extends SigmaEdgeEnv {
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
  securityHeaders: (_request, env) => sigmaCsp(env.SIGMA_FRAME_ANCESTORS),
})
