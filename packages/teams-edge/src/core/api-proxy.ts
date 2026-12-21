// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
//
// Edge proxy: /api/* → SPCS
//
// SPCS ingress strips Access-Control-Allow-Origin from app responses AND requires
// Snowflake session auth (cookie or token). Direct browser calls fail on both counts.
// This proxy solves both: same-origin to the browser, and authenticates to SPCS ingress
// using SPCS_PAT, and injects the user's Snowflake token (decrypted from the edge session)
// as X-User-Access-Token for Cortex on-behalf-of calls. The browser never holds that token.
//
// Runtime secrets (Worker: apps/teams/scripts/set-edge-secrets.sh):
//   SPCS_BASE — full origin of the SPCS endpoint, e.g. https://xyz.snowflakecomputing.app,
//               or the privatelink_ingress_url origin behind a private upstream
//   SPCS_PAT  — Snowflake PAT for SPCS ingress auth (replaces browser Authorization header)
//   ALLOWED_ORIGIN — optional extra origin (in addition to this edge's origin)
//   EDGE_SESSION_SECRET — HMAC key for the edge session minted by /token/exchange; required
//                         on every browser /api/* request before SPCS_PAT is attached
//   Bot per-user identity (all optional; when BOT_LINKS, BOT_LINK_SECRET and BOT_APP_ID are
//   absent the bot path behaves as before and the server falls back to its shared credential):
//   BOT_LINKS (KV binding), BOT_LINK_SECRET, BOT_APP_ID, plus the OBO_* / AZURE_TENANT_ID /
//   SNOWFLAKE_SCOPE secrets used by /token/exchange.
//   With rt.requireBotVerify, BOT_APP_ID is required even without bot links.
//
// Build env: VITE_SPCS_BASE must be empty so the SPA uses relative /api/* URLs.

import {
  allowedOrigins,
  createApiHandler,
  type ApiRequestContext,
} from '@snowflake-agents-embed/edge-core/api-proxy'
import type { BotLinkEnv } from './bot-link'
import { authenticateBot, BOT_ENDPOINT } from './bot-auth'
import { EDGE_SESSION_HEADER, openEdgeSession } from './edge-session'

export { normalizeOrigin } from '@snowflake-agents-embed/edge-core/api-proxy'

export interface ApiEnv extends BotLinkEnv {
  SPCS_BASE: string
  SPCS_PAT: string
  ALLOWED_ORIGIN?: string
  EDGE_SESSION_SECRET: string
}

function teamsOriginPolicy({ request, url, pathname, env }: ApiRequestContext<ApiEnv>): boolean {
  if (pathname === BOT_ENDPOINT) return true
  const origin = request.headers.get('Origin')
  // Browsers omit Origin on same-origin GET/HEAD; Sec-Fetch-Site is browser-set and unforgeable by page scripts.
  const sameOriginRead =
    !origin &&
    (request.method === 'GET' || request.method === 'HEAD') &&
    request.headers.get('Sec-Fetch-Site') === 'same-origin'
  return sameOriginRead || (!!origin && allowedOrigins(url, env).has(origin))
}

export const handleApi = createApiHandler<ApiEnv>({
  requiredSecrets: ['EDGE_SESSION_SECRET'],
  originPolicy: teamsOriginPolicy,
  // The browser path stays uncapped; the bot path caps its own body while reading it.
  async authenticate({ request, env, rt, pathname }) {
    if (pathname === BOT_ENDPOINT) return authenticateBot(request, env, rt)
    const session = request.headers.get(EDGE_SESSION_HEADER)
    const opened = session ? await openEdgeSession(session, env.EDGE_SESSION_SECRET) : null
    if (!opened) return Response.json({ error: 'Unauthorized' }, { status: 401 })
    return { userToken: opened.snowflakeToken }
  },
})

// Pages-style alias kept for the existing tests and any caller still using the old shape.
export const onRequest = (context: { request: Request; env: ApiEnv }): Promise<Response> =>
  handleApi(context.request, context.env)
