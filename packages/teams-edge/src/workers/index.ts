// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Cloudflare Worker entry: the shared edge router, then the tab's static assets.
//
// wrangler.jsonc sets run_worker_first for /api and /token/*, so the SPA fallback never
// answers an edge route. Other paths reach this Worker only when no asset matches.
//
// SPCS_UPSTREAM picks how the proxy reaches SPCS:
//   public (default) — global fetch to the public ingress in SPCS_BASE
//   vpc              — the SPCS_VPC Workers VPC binding (cloudflared in the customer VPC),
//                      with SPCS_BASE set to the privatelink_ingress_url origin. The binding
//                      routes by service, so SPCS_BASE only sets the Host header and SNI.
// Anything else, or vpc without the binding, fails closed: no request is proxied.

import { createWorkerApp } from '@snowflake-agents-embed/edge-core/worker-app'
import { createWorkerRuntime } from '@snowflake-agents-embed/edge-core/worker-runtime'
import type { EdgeRuntime } from '@snowflake-agents-embed/edge-core/runtime'
import { route, type EdgeEnv } from '../core/router'

export interface WorkerEnv extends EdgeEnv {
  ASSETS: Fetcher
  SPCS_UPSTREAM?: string
  SPCS_VPC?: Fetcher
}

// The bot is verified at the edge in every mode; the private ingress has no public hop of its own.
export function workerRuntime(env: WorkerEnv): EdgeRuntime {
  return createWorkerRuntime(env, { requireBotVerify: true })
}

// No securityHeaders: the tab's _headers file sets the page headers on static assets.
export default createWorkerApp<WorkerEnv>({ route, requireBotVerify: true }) satisfies ExportedHandler<WorkerEnv>
