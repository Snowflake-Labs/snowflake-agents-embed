// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Cloudflare Worker entry: the Jira edge router only. The SPA ships inside the Forge app (a Custom UI
// resource), so there are no Worker assets; unrouted paths answer 404.
import { createWorkerApp, type AssetFetcher } from '@snowflake-agents-embed/edge-core/worker-app'
import { createWorkerRuntime } from '@snowflake-agents-embed/edge-core/worker-runtime'
import type { EdgeRuntime } from '@snowflake-agents-embed/edge-core/runtime'
import { route, type JiraEdgeEnv } from '../proxy'
import { jiraCsp } from '../csp'

export interface WorkerEnv extends JiraEdgeEnv {
  ASSETS?: AssetFetcher
  SPCS_UPSTREAM?: string
  SPCS_VPC?: AssetFetcher
}

export function workerRuntime(env: WorkerEnv): EdgeRuntime {
  return createWorkerRuntime(env, { requireBotVerify: false })
}

const notFoundAssets: AssetFetcher = {
  fetch: async () => Response.json({ error: 'Not found' }, { status: 404 }),
}

const app = createWorkerApp<WorkerEnv & { ASSETS: AssetFetcher }>({
  route,
  requireBotVerify: false,
  healthz: true,
  securityHeaders: () => jiraCsp(),
})

export default {
  fetch: (request: Request, env: WorkerEnv) => app.fetch(request, { ...env, ASSETS: env.ASSETS ?? notFoundAssets }),
}
