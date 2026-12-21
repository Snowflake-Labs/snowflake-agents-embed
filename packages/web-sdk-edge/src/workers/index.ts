// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Cloudflare Worker entry: the web-sdk router, then /embed/* and /sdk(.m)js from the ASSETS binding.
// run_worker_first keeps every request on this path, so the asset allowlist in assets.ts always applies.
import { createWorkerApp, type AssetFetcher } from '@snowflake-agents-embed/edge-core/worker-app'
import { createWorkerRuntime } from '@snowflake-agents-embed/edge-core/worker-runtime'
import type { EdgeRuntime } from '@snowflake-agents-embed/edge-core/runtime'
import { serveAsset } from '../assets'
import { webSdkCsp } from '../csp'
import { route, type WebSdkEdgeEnv } from '../proxy'

export interface WorkerEnv extends WebSdkEdgeEnv {
  ASSETS?: AssetFetcher
  SPCS_UPSTREAM?: string
  SPCS_VPC?: AssetFetcher
}

type BoundEnv = WorkerEnv & { ASSETS: AssetFetcher }

export function workerRuntime(env: WorkerEnv): EdgeRuntime {
  return createWorkerRuntime(env, { requireBotVerify: false })
}

// Without the binding the embed page answers 500 (not built) and the SDK 404, rather than throwing.
const noAssets: AssetFetcher = { fetch: async () => new Response(null, { status: 404 }) }

const app = createWorkerApp<BoundEnv>({
  route: (request, env, rt) => route(request, env, rt) ?? serveAsset(request, env.ASSETS),
  requireBotVerify: false,
  healthz: true,
  securityHeaders: (request, env) => webSdkCsp(request, env),
})

export default {
  fetch: (request: Request, env: WorkerEnv) => app.fetch(request, { ...env, ASSETS: env.ASSETS ?? noAssets }),
}
