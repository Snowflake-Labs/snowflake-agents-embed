// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The Jira edge router.
//
//   POST /session/forge         see session.ts.
//   POST /api/jira/events       Forge comment events (FIT bearer, no Origin); see events.ts. Only comments
//        that ask for the bot are forwarded, with the verified author, the app's Jira token (x-forge-oauth-system,
//        spent only on that reply) and, in external-oauth, the author's External OAuth JWT. The server acks
//        within Forge's 5 s window and replies in a comment.
//   /api/*                      the SPA, cross-origin from the Forge CDN, with X-Edge-Session. A user
//        session forwards its External OAuth JWT as X-User-Access-Token; /api/config (GET) is sessionless.
//   GET /.well-known/jwks.json  external-oauth only: the public keys Snowflake may fetch.
//   Every forward carries X-Agents-Session (JIRA_SHARED_SECRET): the server trusts X-Jira-* only alongside it.
import { createApiHandler, type ApiAuthResult, type ApiRequestContext } from '@snowflake-agents-embed/edge-core/api-proxy'
import { BodyTooLargeError, payloadTooLarge, readTextCapped } from '@snowflake-agents-embed/edge-core/body-limit'
import { canonicalizePath, createRoute } from '@snowflake-agents-embed/edge-core/router'
import type { EdgeRuntime } from '@snowflake-agents-embed/edge-core/runtime'
import { isCorsPath, preflight, withCors } from './cors'
import { authMode, isAllowedOrigin, json, misconfigured, portalEnabled, type JiraEdgeEnv } from './env'
import { appAccountId, botLogin, DEFAULT_TRIGGER, isTriggered, parseCommentEvent, verifiedAuthor } from './events'
import { bearerOf, fitFailure, verifiedFit } from './fit-auth'
import { jiraIssuer } from './issuer'
import { TRIGGER_MODULE } from './modules'
import { EDGE_SESSION_HEADER, handleForgeSession, openJiraSession } from './session'

export type { JiraEdgeEnv } from './env'

export const EVENTS_PATH = '/api/jira/events'
const API_MAX = 1_000_000
/** Forge event payloads are small; a comment body is capped well below this by Jira. */
const EVENTS_MAX = 262_144

const unauthorized = () => json({ error: 'Unauthorized' }, 401)

function isConfigRead({ request, pathname }: ApiRequestContext<JiraEdgeEnv>): boolean {
  return pathname === '/api/config' && (request.method === 'GET' || request.method === 'HEAD')
}

/** Jira takes any 2xx as delivered; an empty 200 drops an event without a retry. */
const DROP = () => new Response(null, { status: 200, headers: { 'Cache-Control': 'no-store' } })

async function authenticateEvents(ctx: ApiRequestContext<JiraEdgeEnv>, secret: string): Promise<ApiAuthResult | Response> {
  const { request, env } = ctx
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405, { Allow: 'POST' })
  // Forge retries a failed delivery with a fresh FIT; the server dedupes on the comment id, not the jti.
  const fit = await verifiedFit(bearerOf(request), env, false)
  if (typeof fit === 'string') return fitFailure(fit)
  // Only the comment trigger delivers here, as the app (no user). A UI module's FIT, which a browser can
  // aim at this path through invokeRemote, carries a principal and another module key.
  if (fit.accountId !== undefined || fit.moduleKey !== TRIGGER_MODULE) return json({ error: 'Forbidden' }, 403)
  const appToken = request.headers.get('x-forge-oauth-system')
  if (!appToken) return json({ error: 'Missing app token' }, 400)
  let body: string
  try {
    body = await readTextCapped(request, EVENTS_MAX)
  } catch (err) {
    if (err instanceof BodyTooLargeError) return payloadTooLarge()
    throw err
  }
  const event = parseCommentEvent(body)
  if (!event) return DROP()
  const appId = await appAccountId(fetch, fit.installationId, fit.apiBaseUrl, appToken)
  // Not provably the app's token: drop. Jira unreachable: 503 so Forge retries.
  if (appId === 'not-app') return DROP()
  if (!appId) return json({ error: 'Temporarily unavailable' }, 503, { 'Retry-After': '5' })
  if (!isTriggered(event, env.JIRA_BOT_TRIGGER?.trim() || DEFAULT_TRIGGER, appId)) return DROP()
  const verified = await verifiedAuthor(fetch, fit.apiBaseUrl, event, appToken)
  const author = verified?.accountId
  if (!author || (event.authorId && author !== event.authorId) || author === appId) return DROP()
  // JSM portal customers (accountType 'customer'), apps and unknown account types never drive the bot.
  if (verified.accountType !== 'atlassian') return DROP()

  const extraHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Agents-Session': secret,
    'X-Jira-Installation': fit.installationId,
    'X-Jira-Api-Base': fit.apiBaseUrl,
    'X-Jira-App-Token': appToken,
    'X-Jira-Account': author,
    'X-Jira-Issue': event.issueKey,
    'X-Jira-Comment': event.commentId,
    ...(appId ? { 'X-Jira-App-Account': appId } : {}),
  }
  if (authMode(env) === 'external-oauth') {
    const issuer = jiraIssuer(env)
    if (typeof issuer === 'string') return misconfigured(issuer)
    const login = await botLogin(fetch, env, fit.apiBaseUrl, author, appToken)
    if (login.ok) extraHeaders['X-User-Access-Token'] = (await issuer.issuer.mint(login.login, issuer.role)).token
    else if (login.reason === 'misconfigured') return misconfigured('JIRA_USER_MAP')
    else extraHeaders['X-Jira-Identity-Failure'] = login.reason
  }
  // The server reads only the headers above; the raw event (an unsigned body) stays at the edge.
  return { body: JSON.stringify({ eventType: event.eventType }), extraHeaders }
}

async function authenticateSpa(ctx: ApiRequestContext<JiraEdgeEnv>, secret: string): Promise<ApiAuthResult | Response> {
  const { request, env } = ctx
  const base = { 'X-Agents-Session': secret }
  const presented = request.headers.get(EDGE_SESSION_HEADER)
  if (!presented) return isConfigRead(ctx) ? { extraHeaders: base } : unauthorized()
  if (!env.EDGE_SESSION_SECRET) return misconfigured('missing EDGE_SESSION_SECRET')
  const session = await openJiraSession(presented, env.EDGE_SESSION_SECRET)
  if (!session) return unauthorized()
  const identity = { ...base, 'X-Jira-Installation': session.i, 'X-Jira-Account': session.a }
  if (session.p) return portalEnabled(env) ? { extraHeaders: { ...identity, 'X-Jira-Portal': '1' } } : unauthorized()
  // A session minted under one mode is refused after a switch to another.
  if ((session.m === 'user') !== (authMode(env) === 'external-oauth')) return unauthorized()
  return { userToken: session.tok, extraHeaders: identity }
}

export const handleJiraProxy = createApiHandler<JiraEdgeEnv>({
  // Trigger deliveries come from Forge, not a browser: no Origin. Every SPA call must carry an allowed one.
  originPolicy: ({ request, env, pathname }) => {
    const origin = request.headers.get('Origin')
    return pathname === EVENTS_PATH ? origin === null : !!origin && isAllowedOrigin(origin, env)
  },
  maxBodyBytes: ({ pathname }) => (pathname === EVENTS_PATH ? undefined : API_MAX),
  authenticate: async (ctx) => {
    if (!authMode(ctx.env)) return misconfigured('JIRA_AUTH_MODE')
    const secret = ctx.env.JIRA_SHARED_SECRET?.trim()
    if (!secret) return misconfigured('missing JIRA_SHARED_SECRET')
    return ctx.pathname === EVENTS_PATH ? authenticateEvents(ctx, secret) : authenticateSpa(ctx, secret)
  },
})

async function handleJwks(env: JiraEdgeEnv): Promise<Response> {
  if (authMode(env) !== 'external-oauth') return json({ error: 'Not found' }, 404)
  const issuer = jiraIssuer(env)
  if (typeof issuer === 'string') return misconfigured(issuer)
  return Response.json(await issuer.issuer.jwks(), { headers: { 'Cache-Control': 'public, max-age=300' } })
}

const baseRoute = createRoute<JiraEdgeEnv>({
  handleApi: handleJiraProxy,
  postRoutes: { '/session/forge': (request, env) => handleForgeSession(request, env) },
})

export function route(request: Request, env: JiraEdgeEnv, rt: EdgeRuntime): Promise<Response> | null {
  const early = preflight(request, env)
  if (early) return Promise.resolve(early)
  const pathname = canonicalizePath(new URL(request.url).pathname)
  if (pathname === '/.well-known/jwks.json') {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return Promise.resolve(json({ error: 'Method not allowed' }, 405, { Allow: 'GET' }))
    }
    return handleJwks(env)
  }
  const pending = baseRoute(request, env, rt)
  if (!pending || pathname === null || !isCorsPath(pathname)) return pending
  return pending.then((res) => withCors(res, request, env))
}
