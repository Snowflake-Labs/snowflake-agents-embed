// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { defaultRuntime, type EdgeRuntime } from './runtime'

export interface WorkerUpstreamEnv {
  SPCS_UPSTREAM?: string
  SPCS_VPC?: { fetch: (request: Request) => Promise<Response> }
}

/**
 * SPCS_UPSTREAM picks how the proxy reaches SPCS:
 *   public (default) — global fetch to the public ingress in SPCS_BASE
 *   vpc              — the SPCS_VPC Workers VPC binding
 * Anything else, or vpc without the binding, throws so the Worker can fail closed.
 */
export function createWorkerRuntime(
  env: WorkerUpstreamEnv,
  extras: Pick<EdgeRuntime, 'requireBotVerify'> = { requireBotVerify: true },
): EdgeRuntime {
  const mode = env.SPCS_UPSTREAM || 'public'
  if (mode === 'public') {
    return extras.requireBotVerify === defaultRuntime.requireBotVerify
      ? defaultRuntime
      : { ...defaultRuntime, requireBotVerify: extras.requireBotVerify }
  }
  if (mode === 'vpc') {
    const vpc = env.SPCS_VPC
    if (!vpc) throw new Error('SPCS_UPSTREAM=vpc but the SPCS_VPC binding is missing')
    return {
      upstreamFetch: (request) => vpc.fetch(request),
      clientIp: defaultRuntime.clientIp,
      requireBotVerify: extras.requireBotVerify,
    }
  }
  throw new Error(`Unknown SPCS_UPSTREAM "${mode}"`)
}
