// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The Slack edge router.
//
//   POST /api/slack/{events,interactivity,commands}  Slack-signed webhooks. The edge checks the
//        signature over the raw bytes, answers url_verification itself, drops (200, no body) any
//        team other than SLACK_TEAM_ID, and in per-user modes attaches exactly one of
//        X-User-Access-Token, X-Link-Code or X-Link-Transient (the IdP refresh failed; Slack is
//        never sent a 5xx, which it would retry). An upstream X-Unlink: 1 deletes the link (the
//        header itself is never relayed to Slack).
//   /api/*            the SPA, with X-Edge-Session; per-user modes attach the linked user's token.
//   Every forward carries X-Agents-Session (SLACK_SHARED_SECRET): the server trusts the forwarded
//   identity headers only alongside it.
//   Rate limits: webhooks per team (over the limit: dropped with an empty 200, like another team),
//   the SPA per signed-in user (429). They match the bindings in wrangler.jsonc.
//   POST /session/refresh, POST /session/redeem, GET /link/*   see session.ts and link.ts.
import {
  createApiHandler,
  type ApiAuthResult,
  type ApiRequestContext,
} from '@snowflake-agents-embed/edge-core/api-proxy'
import { TransientRefreshError, type LinkIdentity } from '@snowflake-agents-embed/edge-core/account-link'
import { createEdgeRateLimiter } from '@snowflake-agents-embed/edge-core/rate-limit'
import { BodyTooLargeError, payloadTooLarge } from '@snowflake-agents-embed/edge-core/body-limit'
import { canonicalizePath, createRoute } from '@snowflake-agents-embed/edge-core/router'
import type { EdgeRuntime } from '@snowflake-agents-embed/edge-core/runtime'
import { authMode, isAllowedOrigin, isPerUser, json, misconfigured, type SlackAuthMode, type SlackEdgeEnv } from './env'
import { idpFor, refreshWith, type FetchFn } from './idp'
import { handleLinkCallback, handleLinkStart, handleSlackCallback, type SlackEdgeDeps } from './link'
import { EDGE_SESSION_HEADER, handleSessionRedeem, handleSessionRefresh, openSlackSession, slackLink } from './session'
import { readBytesCapped, verifySlackSignature } from './signature'

export type { SlackEdgeEnv } from './env'
export type { SlackEdgeDeps } from './link'

type Webhook = 'events' | 'interactivity' | 'commands'
const WEBHOOKS: Record<string, Webhook> = {
  '/api/slack/events': 'events',
  '/api/slack/interactivity': 'interactivity',
  '/api/slack/commands': 'commands',
}
/** Slack caps event payloads well below 1 MB; commands and interactivity are small forms. */
const WEBHOOK_MAX: Record<Webhook, number> = { events: 1_000_000, interactivity: 65_536, commands: 65_536 }
const API_MAX = 1_000_000
const SLACK_HEADERS = ['X-Slack-Signature', 'X-Slack-Request-Timestamp', 'X-Slack-Retry-Num', 'X-Slack-Retry-Reason']
const RETRY_LATER = () => json({ error: 'Temporarily unavailable' }, 503, { 'Retry-After': '5' })
const TRANSIENT = Symbol('transient')
/** Slack takes any 200 as the ack; an empty one drops the request without a retry. */
const DROP = () => new Response(null, { status: 200, headers: { 'Cache-Control': 'no-store' } })

/** The server applies the same per-team webhook limit (slack-server routes/webhooks.ts TEAM_LIMIT). */
export const WEBHOOK_LIMIT = { windowMs: 60_000, max: 600 }
export const API_LIMIT = { windowMs: 60_000, max: 120 }
const TOO_MANY = () => json({ error: 'Too many requests' }, 429, { 'Retry-After': '60' })

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0
const webhookOf = (pathname: string): Webhook | undefined => (Object.hasOwn(WEBHOOKS, pathname) ? WEBHOOKS[pathname] : undefined)

function parseJson(text: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(text) as unknown
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})

/** The workspace and acting user of a webhook (either may be missing; bot events have no user). */
function partiesOf(kind: Webhook, text: string): { t?: string; u?: string } {
  let t: unknown
  let u: unknown
  if (kind === 'events') {
    const body = parseJson(text)
    const event = obj(body?.event)
    t = body?.team_id
    // `assistant_thread_started` carries the user on the thread, not on the event.
    u = event.bot_id === undefined ? (event.user ?? obj(event.assistant_thread).user_id) : undefined
  } else {
    const form = new URLSearchParams(text)
    if (kind === 'commands') {
      t = form.get('team_id')
      u = form.get('user_id')
    } else {
      const payload = parseJson(form.get('payload') ?? '')
      const user = obj(payload?.user)
      t = obj(payload?.team).id ?? user.team_id
      u = user.id
    }
  }
  return { ...(str(t) ? { t } : {}), ...(str(u) ? { u } : {}) }
}

interface PerUserDeps {
  env: SlackEdgeEnv
  mode: SlackAuthMode
  fetchFn: FetchFn
}

/** A linked user's access token, `{}` when unlinked, TRANSIENT when the IdP refresh failed, or a config error. */
async function linkedToken(d: PerUserDeps, id: LinkIdentity): Promise<{ token?: string } | typeof TRANSIENT | Response> {
  if (!d.env.BOT_LINKS) return misconfigured('BOT_LINKS')
  if (!d.env.BOT_LINK_SECRET) return misconfigured('BOT_LINK_SECRET')
  const idp = idpFor(d.env, d.mode as 'snowflake-oauth' | 'external-oauth')
  if (typeof idp === 'string') return misconfigured(idp)
  try {
    const r = await slackLink.getLinkedToken(d.env.BOT_LINKS, id, d.env.BOT_LINK_SECRET, refreshWith(idp, d.fetchFn))
    if (r.linked) return { token: r.token }
    // 'missing' is the usual unlinked user; the others drop a link, so say why (no ids or tokens).
    if (r.reason !== 'missing') console.warn(`account link dropped: ${r.reason}${r.detail ? ` (${r.detail})` : ''}`)
    return {}
  } catch (err) {
    if (err instanceof TransientRefreshError) {
      console.warn(`account link refresh failed, kept: ${err.message}`)
      return TRANSIENT
    }
    throw err
  }
}

type Limits = Record<'webhook' | 'api', ReturnType<typeof createEdgeRateLimiter>>

const strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

async function authenticateWebhook(
  ctx: ApiRequestContext<SlackEdgeEnv>,
  kind: Webhook,
  mode: SlackAuthMode,
  fetchFn: FetchFn,
  nowS: () => number,
  limits: Limits,
): Promise<ApiAuthResult | Response> {
  const { request, env } = ctx
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405, { Allow: 'POST' })
  if (!env.SLACK_SIGNING_SECRET) return misconfigured('SLACK_SIGNING_SECRET')
  if (!env.SLACK_SHARED_SECRET) return misconfigured('SLACK_SHARED_SECRET')
  if (!env.SLACK_TEAM_ID) return misconfigured('SLACK_TEAM_ID')
  let bytes: Uint8Array
  try {
    bytes = await readBytesCapped(request, WEBHOOK_MAX[kind])
  } catch (err) {
    if (err instanceof BodyTooLargeError) return payloadTooLarge()
    return json({ error: 'Bad request' }, 400)
  }
  if (!(await verifySlackSignature(request.headers, bytes, env.SLACK_SIGNING_SECRET, nowS()))) {
    return json({ error: 'Unauthorized' }, 401)
  }
  let text: string
  try {
    text = strict.decode(bytes)
  } catch {
    return json({ error: 'Bad request' }, 400)
  }
  if (kind === 'events') {
    const body = parseJson(text)
    if (body?.type === 'url_verification') {
      return str(body.challenge) ? json({ challenge: body.challenge }, 200) : json({ error: 'Bad request' }, 400)
    }
  }

  // Single workspace: another team's request is acked and dropped before any link lookup.
  const parties = partiesOf(kind, text)
  if (parties.t !== env.SLACK_TEAM_ID) return DROP()
  if (!(await limits.webhook(env.RATE_LIMIT_WEBHOOK).allow(`team:${parties.t}`))) return DROP()
  const id: LinkIdentity | null = parties.u ? { t: parties.t, u: parties.u } : null

  const extraHeaders: Record<string, string> = {
    'Content-Type': kind === 'events' ? 'application/json' : 'application/x-www-form-urlencoded',
    'X-Agents-Session': env.SLACK_SHARED_SECRET,
  }
  for (const name of SLACK_HEADERS) {
    const v = request.headers.get(name)
    if (v !== null) extraHeaders[name] = v
  }
  if (id && isPerUser(mode)) {
    const linked = await linkedToken({ env, mode, fetchFn }, id)
    if (linked instanceof Response) return linked
    if (linked === TRANSIENT) extraHeaders['X-Link-Transient'] = '1'
    else if (linked.token) extraHeaders['X-User-Access-Token'] = linked.token
    else extraHeaders['X-Link-Code'] = await slackLink.mintLinkCode(id, env.BOT_LINK_SECRET as string)
  }
  return {
    body: text,
    extraHeaders,
    onUpstream: async (raw) => {
      if (id && isPerUser(mode) && raw.headers.get('X-Unlink') === '1' && env.BOT_LINKS) {
        await slackLink.unlink(env.BOT_LINKS, id)
      }
    },
  }
}

async function authenticateSpa(
  ctx: ApiRequestContext<SlackEdgeEnv>,
  mode: SlackAuthMode,
  fetchFn: FetchFn,
  limits: Limits,
): Promise<ApiAuthResult | Response> {
  const { request, env } = ctx
  if (!env.EDGE_SESSION_SECRET) return misconfigured('EDGE_SESSION_SECRET')
  const presented = request.headers.get(EDGE_SESSION_HEADER)
  const session = presented ? await openSlackSession(presented, env.EDGE_SESSION_SECRET) : null
  if (!session) return json({ error: 'Unauthorized' }, 401)
  if (!(await limits.api(env.RATE_LIMIT_API).allow(`user:${session.t}:${session.u}`))) return TOO_MANY()
  if (!env.SLACK_SHARED_SECRET) return misconfigured('SLACK_SHARED_SECRET')
  // The server checks this Slack user is a full member (no guests, no Slack Connect users) before any
  // credential, in every mode. The values come from the sealed session; the browser cannot set them.
  const extraHeaders = { 'X-Agents-Session': env.SLACK_SHARED_SECRET, 'X-Slack-Team': session.t, 'X-Slack-User': session.u }
  if (!isPerUser(mode)) return { extraHeaders }
  const linked = await linkedToken({ env, mode, fetchFn }, { t: session.t, u: session.u })
  if (linked instanceof Response) return linked
  if (linked === TRANSIENT) return RETRY_LATER()
  if (!linked.token) return json({ error: 'link_required' }, 401)
  return { userToken: linked.token, extraHeaders }
}

/** Webhooks are server to server (no Origin). The SPA must send an allowed Origin, except a same-origin GET. */
function originOk(ctx: ApiRequestContext<SlackEdgeEnv>): boolean {
  if (webhookOf(ctx.pathname)) return true
  const origin = ctx.request.headers.get('Origin')
  if (origin) return origin !== 'null' && isAllowedOrigin(origin, ctx.url, ctx.env)
  const safe = ctx.request.method === 'GET' || ctx.request.method === 'HEAD'
  return safe && ctx.request.headers.get('Sec-Fetch-Site') === 'same-origin'
}

export function createSlackApiHandler(deps: SlackEdgeDeps = {}) {
  const fetchFn: FetchFn = deps.fetch ?? ((input, init) => fetch(input, init))
  const nowS = deps.nowS ?? (() => Math.floor(Date.now() / 1000))
  const limits: Limits = { webhook: createEdgeRateLimiter(WEBHOOK_LIMIT), api: createEdgeRateLimiter(API_LIMIT) }
  return createApiHandler<SlackEdgeEnv>({
    originPolicy: originOk,
    maxBodyBytes: (ctx) => {
      const kind = webhookOf(ctx.pathname)
      return kind ? WEBHOOK_MAX[kind] : API_MAX
    },
    authenticate: async (ctx) => {
      const mode = authMode(ctx.env)
      if (!mode) return json({ error: 'Proxy misconfigured: unknown SLACK_AUTH_MODE' }, 500)
      const kind = webhookOf(ctx.pathname)
      return kind ? authenticateWebhook(ctx, kind, mode, fetchFn, nowS, limits) : authenticateSpa(ctx, mode, fetchFn, limits)
    },
  })
}

const LINK_ROUTES = {
  '/link/start': handleLinkStart,
  '/link/slack/callback': handleSlackCallback,
  '/link/callback': handleLinkCallback,
} as const

export function createSlackRoute(deps: SlackEdgeDeps = {}) {
  const inner = createRoute<SlackEdgeEnv>({
    handleApi: createSlackApiHandler(deps),
    postRoutes: {
      '/session/refresh': (request, env) => handleSessionRefresh(request, env, deps.nowS),
      '/session/redeem': (request, env) => handleSessionRedeem(request, env),
    },
  })
  return function route(request: Request, env: SlackEdgeEnv, rt: EdgeRuntime): Promise<Response> | null {
    const pathname = canonicalizePath(new URL(request.url).pathname)
    if (pathname !== null && Object.hasOwn(LINK_ROUTES, pathname)) {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return Promise.resolve(json({ error: 'Method not allowed' }, 405, { Allow: 'GET' }))
      }
      return LINK_ROUTES[pathname as keyof typeof LINK_ROUTES](request, env, deps)
    }
    return inner(request, env, rt)
  }
}

export const route = createSlackRoute()
