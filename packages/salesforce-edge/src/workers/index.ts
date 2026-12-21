// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Cloudflare Worker entry: the Salesforce edge router only. The SPA ships in the org's static
// resource, so there are no Worker assets; unrouted paths answer 404.
import { createWorkerApp, type AssetFetcher } from '@snowflake-agents-embed/edge-core/worker-app'
import { createWorkerRuntime } from '@snowflake-agents-embed/edge-core/worker-runtime'
import type { EdgeRuntime } from '@snowflake-agents-embed/edge-core/runtime'
import { route, type SalesforceEdgeEnv } from '../proxy'
import { salesforceCsp } from '../csp'

export interface WorkerEnv extends SalesforceEdgeEnv {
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
  securityHeaders: () => salesforceCsp(),
})

export default {
  fetch: (request: Request, env: WorkerEnv) => app.fetch(request, { ...env, ASSETS: env.ASSETS ?? notFoundAssets }),
}
