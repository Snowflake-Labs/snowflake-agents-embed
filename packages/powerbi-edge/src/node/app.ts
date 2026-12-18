// Self-hosted edge: the same router as the Worker, on Node. The request URL is rebuilt from
// PUBLIC_ORIGIN and the caller IP comes from the socket (or X-Forwarded-For for the
// configured number of trusted proxy hops).
import { RESPONSE_DROP, clientIpFrom, rebuildRequest } from '@snowflake-agents-embed/edge-core/node-app'
import type { EdgeRuntime } from '@snowflake-agents-embed/edge-core/runtime'
import { route, type PowerBiEdgeEnv } from '../proxy'

export interface NodeEdgeConfig {
  publicOrigin: string
  trustedProxyHops: number
  env: PowerBiEdgeEnv
  upstreamFetch?: (request: Request) => Promise<Response>
}

export interface NodeEdge {
  handle(request: Request, socketIp: string | null): Promise<Response>
}

export { clientIpFrom, rebuildRequest }

function cleanUpstreamResponse(res: Response): Response {
  const headers = new Headers(res.headers)
  for (const name of RESPONSE_DROP) headers.delete(name)
  if (res.status === 413) headers.set('connection', 'close')
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}

const healthzResponse = (): Response => new Response('ok', { headers: { 'cache-control': 'no-store' } })
const notFoundJson = (): Response => Response.json({ error: 'Not found' }, { status: 404 })

export function createNodeEdge(config: NodeEdgeConfig): NodeEdge {
  const ips = new WeakMap<Request, string | null>()
  const rt: EdgeRuntime = {
    upstreamFetch: config.upstreamFetch ?? ((r) => fetch(r)),
    clientIp: (r) => ips.get(r) ?? null,
    requireBotVerify: false,
  }
  return {
    async handle(original, socketIp) {
      if (new URL(original.url).pathname === '/healthz') return healthzResponse()
      const ip = clientIpFrom(original.headers.get('x-forwarded-for'), config.trustedProxyHops, socketIp)
      const request = rebuildRequest(original, config.publicOrigin)
      ips.set(request, ip)
      const routed = await route(request, config.env, rt)
      return routed ? cleanUpstreamResponse(routed) : notFoundJson()
    },
  }
}
