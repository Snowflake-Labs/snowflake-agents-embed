// Entry point for the self-hosted edge. Run: tsx src/node/server.ts (see apps/powerbi/edge.Dockerfile).
import { serve } from '@hono/node-server'
import { createNodeEdge } from './app'

process.umask(0o077)

const publicOrigin = process.env.PUBLIC_ORIGIN
if (!publicOrigin) throw new Error('Missing PUBLIC_ORIGIN')
const edge = createNodeEdge({
  publicOrigin,
  trustedProxyHops: Number(process.env.TRUSTED_PROXY_HOPS ?? '0'),
  env: {
    SPCS_BASE: process.env.SPCS_BASE ?? '',
    SPCS_PAT: process.env.SPCS_PAT ?? '',
    EDGE_SESSION_SECRET: process.env.EDGE_SESSION_SECRET ?? '',
    AZURE_TENANT_ID: process.env.AZURE_TENANT_ID ?? '',
    OBO_CLIENT_ID: process.env.OBO_CLIENT_ID ?? '',
    OBO_CLIENT_SECRET: process.env.OBO_CLIENT_SECRET ?? '',
    SNOWFLAKE_SCOPE: process.env.SNOWFLAKE_SCOPE ?? '',
    POWERBI_SHARED_SECRET: process.env.POWERBI_SHARED_SECRET || undefined,
    POWERBI_GATEWAY: process.env.POWERBI_GATEWAY || undefined,
    GATEWAY_CLIENT_ID: process.env.GATEWAY_CLIENT_ID || undefined,
    ENTRA_AUDIENCE_URI: process.env.ENTRA_AUDIENCE_URI,
    ENTRA_ALLOWED_CLIENT_IDS: process.env.ENTRA_ALLOWED_CLIENT_IDS,
    ENTRA_REQUIRED_SCOPE: process.env.ENTRA_REQUIRED_SCOPE,
  },
})

serve(
  {
    port: Number(process.env.PORT ?? '8080'),
    hostname: process.env.HOST || '0.0.0.0',
    fetch: (request: Request, bindings: { incoming: { socket: { remoteAddress?: string } } }) =>
      edge.handle(request, bindings?.incoming?.socket?.remoteAddress ?? null),
  },
  (info) => console.log(`powerbi-edge listening on ${info.address}:${info.port} for ${publicOrigin}`),
)
