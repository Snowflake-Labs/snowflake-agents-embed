// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The account-link round trip: Sign in with Slack proves who the browser is, then the user signs
// in to Snowflake (or Entra) and the edge seals the refresh token under team:user.
//
//   GET /link/start?code=<link code>   from the bot's sign-in button (per-user modes)
//   GET /link/start?app=1              from the SPA; ends at /#code=<one-time code>
//   GET /link/slack/callback           Slack OIDC; the id_token must name the code's team and user
//   GET /link/callback                 the IdP; requires a refresh token, uses up the code
//
// The state cookie is encrypted with EDGE_SESSION_SECRET, bound to the `state` parameter, and
// scoped to /link. It also carries the Slack nonce and the PKCE verifier.
import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose'
import {
  createOAuthStateCodec,
  createPkcePair,
  OAUTH_STATE_TTL_S,
  randomToken,
  type LinkIdentity,
} from '@snowflake-agents-embed/edge-core/account-link'
import { authMode, isPerUser, publicBase, type SlackAuthMode, type SlackEdgeEnv } from './env'
import { exchangeCode, idpFor, type FetchFn } from './idp'
import { page } from './pages'
import { mintRedeemCode, slackLink } from './session'

export interface SlackEdgeDeps {
  /** For Slack, Snowflake and Entra token calls. Default global fetch. */
  fetch?: FetchFn
  /** Slack's OIDC signing keys. Default the remote JWKS at slack.com. */
  slackJwks?: JWTVerifyGetKey
  nowS?: () => number
}

export const SLACK_ISSUER = 'https://slack.com'
const SLACK_AUTHORIZE = 'https://slack.com/openid/connect/authorize'
const SLACK_TOKEN = 'https://slack.com/api/openid.connect.token'
const SLACK_JWKS = 'https://slack.com/openid/connect/keys'
const TEAM_CLAIM = 'https://slack.com/team_id'
const USER_CLAIM = 'https://slack.com/user_id'
export const STATE_COOKIE = 'slack_link_state'

interface LinkState extends Record<string, unknown> {
  /** Bound to the `state` query parameter. */
  s: string
  step: 'slack' | 'idp'
  app: boolean
  nonce?: string
  t?: string
  u?: string
  n?: string
  jti?: string
  /** PKCE verifier. */
  v?: string
}

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0
const optStr = (v: unknown) => v === undefined || str(v)

const stateCodec = createOAuthStateCodec<LinkState>(
  { issuer: 'agents-embed-slack-link-state', salt: 'agents-embed-slack-link-state', secretName: 'EDGE_SESSION_SECRET' },
  (p) => {
    if (!str(p.s) || (p.step !== 'slack' && p.step !== 'idp') || typeof p.app !== 'boolean') return null
    if (![p.nonce, p.t, p.u, p.n, p.jti, p.v].every(optStr)) return null
    const { s, step, app, nonce, t, u, n, jti, v } = p as LinkState
    return { s, step, app, nonce, t, u, n, jti, v }
  },
)

let remoteJwks: JWTVerifyGetKey | undefined
const defaultJwks = () => (remoteJwks ??= createRemoteJWKSet(new URL(SLACK_JWKS)))

const cookie = (value: string, maxAge: number) =>
  `${STATE_COOKIE}=${value}; Path=/link; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`
const CLEAR_COOKIE = cookie('', 0)

function readCookie(request: Request): string | null {
  for (const part of (request.headers.get('Cookie') ?? '').split(';')) {
    const [name, ...rest] = part.trim().split('=')
    if (name === STATE_COOKIE) return rest.join('=') || null
  }
  return null
}

function redirect(location: string, setCookie: string): Response {
  return new Response(null, {
    status: 302,
    headers: { Location: location, 'Set-Cookie': setCookie, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
  })
}

const failPage = (message: string, status: number) =>
  page('Sign-in failed', message, status, { 'Set-Cookie': CLEAR_COOKIE })
const misconfiguredPage = (key: string) =>
  page('Sign-in unavailable', `This edge is misconfigured (missing ${key}). Contact your administrator.`, 500)
const EXPIRED = 'This sign-in attempt expired. Start again from Slack.'

interface Ctx {
  env: SlackEdgeEnv
  mode: SlackAuthMode
  url: URL
  base: string
  sessionSecret: string
  fetchFn: FetchFn
  nowS: number
}

/** The checks every link route shares, or the error page. */
function prepare(request: Request, env: SlackEdgeEnv, deps: SlackEdgeDeps): Ctx | Response {
  const mode = authMode(env)
  if (!mode) return misconfiguredPage('a valid SLACK_AUTH_MODE')
  for (const key of ['EDGE_SESSION_SECRET', 'SLACK_CLIENT_ID', 'SLACK_CLIENT_SECRET'] as const) {
    if (!env[key]) return misconfiguredPage(key)
  }
  if (isPerUser(mode)) {
    for (const key of ['BOT_LINKS', 'BOT_LINK_SECRET'] as const) if (!env[key]) return misconfiguredPage(key)
  }
  const url = new URL(request.url)
  return {
    env,
    mode,
    url,
    base: publicBase(env, url),
    sessionSecret: env.EDGE_SESSION_SECRET as string,
    fetchFn: deps.fetch ?? ((input, init) => fetch(input, init)),
    nowS: deps.nowS?.() ?? Math.floor(Date.now() / 1000),
  }
}

async function loadState(request: Request, ctx: Ctx, step: LinkState['step']): Promise<LinkState | null> {
  const raw = readCookie(request)
  const state = raw ? await stateCodec.open(raw, ctx.sessionSecret) : null
  if (!state || state.step !== step || state.s !== ctx.url.searchParams.get('state')) return null
  return state
}

async function finishSpa(ctx: Ctx, id: LinkIdentity, name: string | undefined): Promise<Response> {
  const code = await mintRedeemCode({ ...id, ...(name ? { n: name } : {}), a: ctx.nowS }, ctx.sessionSecret)
  return redirect(`/#code=${encodeURIComponent(code)}`, CLEAR_COOKIE)
}

export async function handleLinkStart(request: Request, env: SlackEdgeEnv, deps: SlackEdgeDeps = {}): Promise<Response> {
  const ctx = prepare(request, env, deps)
  if (ctx instanceof Response) return ctx
  const app = ctx.url.searchParams.get('app') === '1'
  let state: LinkState
  if (app) {
    // The id_token's team is checked against SLACK_TEAM_ID, so the SPA admits one workspace only.
    if (!env.SLACK_TEAM_ID) return misconfiguredPage('SLACK_TEAM_ID')
    state = { s: randomToken(), step: 'slack', app, nonce: randomToken(), t: env.SLACK_TEAM_ID }
  } else {
    if (!isPerUser(ctx.mode)) return page('Nothing to link', 'This workspace does not need a Snowflake sign-in.', 400)
    const code = ctx.url.searchParams.get('code')
    const opened = code ? await slackLink.openLinkCode(code, env.BOT_LINK_SECRET as string) : null
    if (!opened) return page('Link expired', 'This sign-in link is invalid or has expired. Ask the bot for a new one.', 400)
    state = { s: randomToken(), step: 'slack', app, nonce: randomToken(), t: opened.t, u: opened.u, jti: opened.jti }
  }
  const q = new URLSearchParams({
    response_type: 'code',
    scope: 'openid',
    client_id: env.SLACK_CLIENT_ID as string,
    redirect_uri: `${ctx.base}/link/slack/callback`,
    state: state.s,
    nonce: state.nonce as string,
    team: state.t as string,
  })
  const sealed = await stateCodec.seal(state, ctx.sessionSecret, OAUTH_STATE_TTL_S)
  return redirect(`${SLACK_AUTHORIZE}?${q}`, cookie(sealed, OAUTH_STATE_TTL_S))
}

async function slackIdToken(ctx: Ctx, code: string): Promise<string | null> {
  try {
    const res = await ctx.fetchFn(SLACK_TOKEN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        client_id: ctx.env.SLACK_CLIENT_ID as string,
        client_secret: ctx.env.SLACK_CLIENT_SECRET as string,
        code,
        redirect_uri: `${ctx.base}/link/slack/callback`,
      }).toString(),
    })
    const body = (await res.json()) as { ok?: unknown; id_token?: unknown }
    return res.ok && body.ok === true && str(body.id_token) ? body.id_token : null
  } catch {
    return null
  }
}

export async function handleSlackCallback(request: Request, env: SlackEdgeEnv, deps: SlackEdgeDeps = {}): Promise<Response> {
  const ctx = prepare(request, env, deps)
  if (ctx instanceof Response) return ctx
  const state = await loadState(request, ctx, 'slack')
  if (!state) return failPage(EXPIRED, 400)
  const code = ctx.url.searchParams.get('code')
  if (ctx.url.searchParams.has('error') || !code) return failPage('Sign in with Slack was cancelled.', 400)

  const idToken = await slackIdToken(ctx, code)
  if (!idToken) return failPage('Slack did not complete the sign-in. Try again.', 502)
  let claims: JWTPayload
  try {
    ;({ payload: claims } = await jwtVerify(idToken, deps.slackJwks ?? defaultJwks(), {
      issuer: SLACK_ISSUER,
      audience: env.SLACK_CLIENT_ID,
      currentDate: new Date(ctx.nowS * 1000),
    }))
  } catch {
    return failPage('The Slack sign-in could not be verified.', 401)
  }
  if (claims.nonce !== state.nonce) return failPage('The Slack sign-in could not be verified.', 401)
  const t = claims[TEAM_CLAIM]
  const u = claims[USER_CLAIM]
  // A leaked link code must not let another Slack user attach their own Snowflake login.
  if (!str(t) || !str(u) || t !== state.t || (!state.app && u !== state.u)) {
    return failPage('You signed in to Slack as a different user or workspace than this link is for.', 403)
  }
  const id = { t, u }
  const name = str(claims.name) ? claims.name : undefined

  if (state.app) {
    if (!isPerUser(ctx.mode)) return finishSpa(ctx, id, name)
    if (await slackLink.hasLink(env.BOT_LINKS!, id, env.BOT_LINK_SECRET as string)) return finishSpa(ctx, id, name)
  }
  const idp = idpFor(env, ctx.mode as 'snowflake-oauth' | 'external-oauth')
  if (typeof idp === 'string') return misconfiguredPage(idp)
  const pkce = await createPkcePair()
  const next: LinkState = { s: randomToken(), step: 'idp', app: state.app, ...id, n: name, jti: state.jti, v: pkce.verifier }
  const sealed = await stateCodec.seal(next, ctx.sessionSecret, OAUTH_STATE_TTL_S)
  const location = idp.authorizeUrl({ redirectUri: `${ctx.base}/link/callback`, state: next.s, challenge: pkce.challenge })
  return redirect(location, cookie(sealed, OAUTH_STATE_TTL_S))
}

export async function handleLinkCallback(request: Request, env: SlackEdgeEnv, deps: SlackEdgeDeps = {}): Promise<Response> {
  const ctx = prepare(request, env, deps)
  if (ctx instanceof Response) return ctx
  if (!isPerUser(ctx.mode)) return page('Nothing to link', 'This workspace does not need a Snowflake sign-in.', 400)
  const state = await loadState(request, ctx, 'idp')
  if (!state || !state.t || !state.u || !state.v) return failPage(EXPIRED, 400)
  const code = ctx.url.searchParams.get('code')
  if (ctx.url.searchParams.has('error') || !code) return failPage('The Snowflake sign-in was cancelled.', 400)
  const idp = idpFor(env, ctx.mode as 'snowflake-oauth' | 'external-oauth')
  if (typeof idp === 'string') return misconfiguredPage(idp)

  const tokens = await exchangeCode(idp, ctx.fetchFn, { code, redirectUri: `${ctx.base}/link/callback`, verifier: state.v })
  if (!tokens) return failPage('The Snowflake sign-in could not be completed. Try again.', 502)
  if (!tokens.refreshToken) {
    return failPage('The sign-in did not return a refresh token. Ask your administrator to enable refresh tokens.', 502)
  }
  const kv = env.BOT_LINKS!
  const id = { t: state.t, u: state.u }
  if (state.jti && !(await slackLink.consumeJti(kv, state.jti))) {
    return failPage('This sign-in link was already used. Ask the bot for a new one.', 400)
  }
  await slackLink.saveLink(
    kv,
    id,
    { rt: tokens.refreshToken, at: tokens.accessToken, atExp: ctx.nowS + tokens.expiresIn },
    env.BOT_LINK_SECRET as string,
  )
  if (state.app) return finishSpa(ctx, id, state.n)
  return page('Linked', 'Your Slack account is now linked to Snowflake. Return to Slack.', 200, { 'Set-Cookie': CLEAR_COOKIE })
}
