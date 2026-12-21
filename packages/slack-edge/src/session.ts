// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The SPA's edge session: an encrypted {t, u, n?, a} handle sent as X-Edge-Session. It lives at
// most an hour; /session/refresh renews it until `a` (the Slack sign-in) is 12 hours old.
//
// Sign-in does not put the session in the URL. It ends at `/#code=<code>`: a sealed, 60 second,
// single-use code that the SPA trades at POST /session/redeem, so a URL that leaks through
// history or a screenshot cannot be replayed. The code is spent in BOT_LINKS when it is bound
// (atomically on the Node edge's SQLite, best effort on Workers KV), else in this isolate's memory.
import {
  createEdgeSessionCodec,
  EDGE_SESSION_HEADER,
  EDGE_SESSION_MAX_TTL_S,
  edgeSessionTtlS,
} from '@snowflake-agents-embed/edge-core/edge-session'
import { createAccountLink, randomToken, type KvLike } from '@snowflake-agents-embed/edge-core/account-link'
import { BodyTooLargeError, readTextCapped } from '@snowflake-agents-embed/edge-core/body-limit'
import { authMode, isAllowedOrigin, isPerUser, json, misconfigured, type SlackEdgeEnv } from './env'

export { EDGE_SESSION_HEADER }

const ISSUER = 'agents-embed-slack-edge'
export const SESSION_MAX_AGE_S = 12 * 60 * 60
export const REDEEM_CODE_TTL_S = 60
const MAX_SESSION_BODY = 4096

export interface SlackSession {
  t: string
  u: string
  n?: string
  /** First sign-in, epoch seconds. */
  a: number
}

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0

const encodeClaims = (s: SlackSession) => ({ t: s.t, u: s.u, a: s.a, ...(s.n ? { n: s.n } : {}) })
const decodeClaims = (p: Record<string, unknown>): SlackSession | null => {
  if (!str(p.t) || !str(p.u) || typeof p.a !== 'number' || !Number.isFinite(p.a)) return null
  return { t: p.t, u: p.u, a: p.a, ...(str(p.n) ? { n: p.n } : {}) }
}

const codec = createEdgeSessionCodec<SlackSession>({ issuer: ISSUER, salt: ISSUER, info: 'edge-session/v1', encode: encodeClaims, decode: decodeClaims })

export const openSlackSession = codec.open

const codeCodec = createEdgeSessionCodec<SlackSession & { j: string }>({
  issuer: 'agents-embed-slack-spa-code',
  salt: ISSUER,
  info: 'spa-code/v1',
  encode: (s) => ({ ...encodeClaims(s), j: s.j }),
  decode: (p) => {
    const s = decodeClaims(p)
    return s && str(p.j) ? { ...s, j: p.j } : null
  },
})

export const slackLink = createAccountLink({ issuer: 'agents-embed-slack-link', salt: 'agents-embed-slack-link' })

export async function mintSlackSession(
  claims: SlackSession,
  secret: string,
): Promise<{ session: string; expiresIn: number }> {
  const expiresIn = edgeSessionTtlS(EDGE_SESSION_MAX_TTL_S)
  return { session: await codec.sign(claims, secret, expiresIn), expiresIn }
}

/** POST /session/refresh: renew a still-valid session for the same identity and sign-in time. */
export async function handleSessionRefresh(
  request: Request,
  env: SlackEdgeEnv,
  nowS: () => number = () => Math.floor(Date.now() / 1000),
): Promise<Response> {
  const mode = authMode(env)
  if (!mode) return json({ error: 'Proxy misconfigured: unknown SLACK_AUTH_MODE' }, 500)
  if (!env.EDGE_SESSION_SECRET) return misconfigured('EDGE_SESSION_SECRET')
  const origin = request.headers.get('Origin')
  if (!origin || origin === 'null' || !isAllowedOrigin(origin, new URL(request.url), env)) {
    return json({ error: 'Forbidden origin' }, 403)
  }
  try {
    await readTextCapped(request, MAX_SESSION_BODY)
  } catch (err) {
    if (err instanceof BodyTooLargeError) return json({ error: 'Payload too large' }, 413, { Connection: 'close' })
    throw err
  }
  const presented = request.headers.get(EDGE_SESSION_HEADER)
  const session = presented ? await codec.open(presented, env.EDGE_SESSION_SECRET) : null
  if (!session) return json({ error: 'Unauthorized' }, 401)
  if (nowS() - session.a > SESSION_MAX_AGE_S) return json({ error: 'reauth_required' }, 401)
  if (isPerUser(mode)) {
    if (!env.BOT_LINKS) return misconfigured('BOT_LINKS')
    if (!env.BOT_LINK_SECRET) return misconfigured('BOT_LINK_SECRET')
    if (!(await slackLink.hasLink(env.BOT_LINKS, { t: session.t, u: session.u }, env.BOT_LINK_SECRET))) {
      return json({ error: 'link_required' }, 401)
    }
  }
  const minted = await mintSlackSession(session, env.EDGE_SESSION_SECRET)
  return json({ ...minted, ...(session.n ? { userName: session.n } : {}) }, 200)
}

/** The one-time code sign-in ends with; the SPA redeems it for a session. */
export async function mintRedeemCode(claims: SlackSession, secret: string): Promise<string> {
  return codeCodec.sign({ ...claims, j: randomToken(16) }, secret, REDEEM_CODE_TTL_S)
}

/** Where codes are spent when BOT_LINKS is not bound; outlives the code's TTL, then swept. */
function memorySpent(now: () => number = Date.now): KvLike {
  const spent = new Map<string, number>()
  return {
    get: async (k) => ((spent.get(k) ?? 0) > now() ? '1' : null),
    put: async (k, _v, o) => {
      const t = now()
      for (const [key, exp] of spent) if (exp <= t) spent.delete(key)
      spent.set(k, t + (o?.expirationTtl ?? REDEEM_CODE_TTL_S) * 1000)
    },
    delete: async (k) => void spent.delete(k),
  }
}
const isolateSpent = memorySpent()

/** POST /session/redeem {code}: spend a sign-in code once and return the session it names. */
export async function handleSessionRedeem(request: Request, env: SlackEdgeEnv): Promise<Response> {
  if (!authMode(env)) return json({ error: 'Proxy misconfigured: unknown SLACK_AUTH_MODE' }, 500)
  if (!env.EDGE_SESSION_SECRET) return misconfigured('EDGE_SESSION_SECRET')
  const origin = request.headers.get('Origin')
  if (!origin || origin === 'null' || !isAllowedOrigin(origin, new URL(request.url), env)) {
    return json({ error: 'Forbidden origin' }, 403)
  }
  let raw: string
  try {
    raw = await readTextCapped(request, MAX_SESSION_BODY)
  } catch (err) {
    if (err instanceof BodyTooLargeError) return json({ error: 'Payload too large' }, 413, { Connection: 'close' })
    throw err
  }
  let code: unknown
  try {
    code = (JSON.parse(raw) as { code?: unknown }).code
  } catch {
    return json({ error: 'Bad request' }, 400)
  }
  const claims = str(code) ? await codeCodec.open(code, env.EDGE_SESSION_SECRET) : null
  if (!claims || !(await slackLink.consumeJti(env.BOT_LINKS ?? isolateSpent, `spa:${claims.j}`))) {
    return json({ error: 'Unauthorized' }, 401)
  }
  const { j: _j, ...session } = claims
  const minted = await mintSlackSession(session, env.EDGE_SESSION_SECRET)
  return json({ ...minted, ...(session.n ? { userName: session.n } : {}) }, 200)
}
