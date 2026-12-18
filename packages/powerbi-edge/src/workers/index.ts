// Cloudflare Worker entry. SPCS_UPSTREAM=vpc routes through the SPCS_VPC Workers VPC binding;
// vpc without the binding, or an unknown mode, fails closed: no request is proxied.
import { createWorkerRuntime } from '@snowflake-agents-embed/edge-core/worker-runtime'
import type { EdgeRuntime } from '@snowflake-agents-embed/edge-core/runtime'
import { route, type PowerBiEdgeEnv } from '../proxy'

export interface WorkerEnv extends PowerBiEdgeEnv {
  SPCS_UPSTREAM?: string
  SPCS_VPC?: { fetch: (request: Request) => Promise<Response> }
}

export function workerRuntime(env: WorkerEnv): EdgeRuntime {
  return createWorkerRuntime(env, { requireBotVerify: false })
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    let rt: EdgeRuntime
    try {
      rt = workerRuntime(env)
    } catch (err) {
      console.error('Edge misconfigured:', (err as Error).message)
      return Response.json({ error: 'Edge misconfigured' }, { status: 500 })
    }
    return (await route(request, env, rt)) ?? Response.json({ error: 'Not found' }, { status: 404 })
  },
}
