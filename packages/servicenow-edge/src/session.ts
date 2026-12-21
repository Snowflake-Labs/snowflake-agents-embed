// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The ServiceNow edge session: an encrypted handle the /embed/ SPA sends as X-Edge-Session on /api.
//
// Every session is bound to the parent origin (`po`, a ServiceNow instance) that framed the SPA, checked
// against ALLOWED_ORIGIN at mint and again on every proxied call, so removing an instance ends its sessions.
// external-oauth: minted from the ServiceNow-signed JWT the edge verified; the JWT stays in the session and
// only the edge forwards it as X-User-Access-Token. The session never outlives it.
// snowflake-oauth: minted once the server's broker reports the popup sign-in done; it carries the broker sid.
// Service modes: the page has no identity the edge can check, so the session only proves the caller passed
// the origin gate. It expires within an hour and dies when EDGE_SESSION_SECRET is rotated.
import {
  createEdgeSessionCodec,
  EDGE_SESSION_HEADER,
  EDGE_SESSION_MAX_TTL_S,
  edgeSessionTtlS,
} from '@snowflake-agents-embed/edge-core/edge-session'
import { forwardToSpcs, missingSpcsConfig } from '@snowflake-agents-embed/edge-core/api-proxy'
import { BodyTooLargeError, readTextCapped } from '@snowflake-agents-embed/edge-core/body-limit'
import { isCompletionCode } from '@snowflake-agents-embed/edge-core/oauth-completion'
import type { EdgeRuntime } from '@snowflake-agents-embed/edge-core/runtime'
import { looksLikeJwt, verifyServiceNowJwt } from './jwt'
import {
  authMode,
  isParentOrigin,
  isSameOriginCall,
  isServiceMode,
  isUserTokenMode,
  type ServiceNowAuthMode,
  type ServiceNowEdgeEnv,
} from './origin'

export { EDGE_SESSION_HEADER }

const ISSUER = 'agents-embed-servicenow-edge'
const MAX_SESSION_BODY = 8192

export type ServiceNowSession =
  | { m: 'jwt'; tok: string; po: string }
  | { m: 'oauth'; sid: string; po: string }
  | { m: 'svc'; po: string }

const codec = createEdgeSessionCodec<ServiceNowSession>({
  issuer: ISSUER,
  salt: ISSUER,
  info: 'edge-session/v1',
  encode: (s) => {
    if (s.m === 'jwt') return { m: 'jwt', tok: s.tok, po: s.po }
    if (s.m === 'oauth') return { m: 'oauth', sft: s.sid, po: s.po }
    return { m: 'svc', po: s.po }
  },
  decode: (p) => {
    if (typeof p.po !== 'string' || !p.po) return null
    if (p.m === 'svc') return { m: 'svc', po: p.po }
    if (p.m === 'jwt' && typeof p.tok === 'string' && p.tok) return { m: 'jwt', tok: p.tok, po: p.po }
    if (p.m === 'oauth' && typeof p.sft === 'string' && p.sft) return { m: 'oauth', sid: p.sft, po: p.po }
    return null
  },
})

export const signServiceNowSession = codec.sign
export const openServiceNowSession = codec.open

export const json = (body: unknown, status: number) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

interface Admitted {
  parentOrigin: string
  body: Record<string, unknown>
  secret: string
}

/**
 * Shared mint preconditions: config, secret, a same-origin browser call, a small JSON body, and a
 * `parentOrigin` on the instance allowlist.
 */
async function admit(request: Request, env: ServiceNowEdgeEnv): Promise<Admitted | Response> {
  const misconfigured = missingSpcsConfig(env)
  if (misconfigured) return misconfigured
  if (!env.EDGE_SESSION_SECRET) return json({ error: 'Proxy misconfigured: missing EDGE_SESSION_SECRET' }, 500)
  if (!isSameOriginCall(request, new URL(request.url), true)) return json({ error: 'Forbidden origin' }, 403)
  let text: string
  try {
    text = await readTextCapped(request, MAX_SESSION_BODY)
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      return Response.json({ error: 'Payload too large' }, { status: 413, headers: { Connection: 'close' } })
    }
    throw err
  }
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    return json({ error: 'Bad request' }, 400)
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'Bad request' }, 400)
  const parentOrigin = (body as { parentOrigin?: unknown }).parentOrigin
  if (typeof parentOrigin !== 'string' || !isParentOrigin(parentOrigin, env)) {
    return json({ error: 'Forbidden parent origin' }, 403)
  }
  return { parentOrigin, body: body as Record<string, unknown>, secret: env.EDGE_SESSION_SECRET }
}

/** 409 unless the configured mode is `allowed`. */
function wrongMode(env: ServiceNowEdgeEnv, allowed: (m: ServiceNowAuthMode | null) => boolean): Response | null {
  return allowed(authMode(env)) ? null : json({ error: 'Not available in this auth mode' }, 409)
}

const JWT_FAILURE = {
  misconfigured: ['Proxy misconfigured: token verification', 500],
  invalid: ['Invalid token', 401],
  expiring: ['Token expires too soon', 401],
  replayed: ['Token already used', 401],
} as const

/** POST /session/jwt {token, parentOrigin}: verify the ServiceNow JWT and seal it into an origin-bound session. */
export async function handleJwtSession(request: Request, env: ServiceNowEdgeEnv): Promise<Response> {
  const refused = wrongMode(env, (m) => m === 'external-oauth')
  if (refused) return refused
  const admitted = await admit(request, env)
  if (admitted instanceof Response) return admitted
  const token = admitted.body.token
  if (!looksLikeJwt(token)) return json({ error: JWT_FAILURE.invalid[0] }, JWT_FAILURE.invalid[1])
  const verdict = await verifyServiceNowJwt(token, env)
  if (!verdict.ok) return json({ error: JWT_FAILURE[verdict.reason][0] }, JWT_FAILURE[verdict.reason][1])
  const ttl = edgeSessionTtlS(verdict.jwt.expiresInS)
  const session = await signServiceNowSession({ m: 'jwt', tok: token, po: admitted.parentOrigin }, admitted.secret, ttl)
  return json({ session, expiresIn: ttl }, 200)
}

/** POST /session/oauth {sid, code?, parentOrigin}: mint a session once the broker reports the sign-in done. */
export async function handleOAuthSession(request: Request, env: ServiceNowEdgeEnv, rt: EdgeRuntime): Promise<Response> {
  const refused = wrongMode(env, (m) => m === 'snowflake-oauth')
  if (refused) return refused
  const admitted = await admit(request, env)
  if (admitted instanceof Response) return admitted
  const { sid, code } = admitted.body
  if (typeof sid !== 'string' || !sid || sid.length > 512) return json({ error: 'Bad request' }, 400)
  if (!isCompletionCode(code)) return json({ error: 'Bad request' }, 400)

  // The original request, so the runtime still knows the client IP for the server's rate limit.
  // The popup's completion code rides along on the first call; the broker redeems it once.
  const res = await forwardToSpcs({
    request,
    env,
    rt,
    upstreamPath: '/oauth/poll',
    body: JSON.stringify(code === undefined ? { sid } : { sid, code }),
    extraRequestHeaders: { 'Content-Type': 'application/json' },
  })
  // 410, not the broker's 404: a 404 from /session/* tells the SPA there is no edge in front.
  if (res.status === 404 || res.status === 400) return json({ error: 'Unknown sid' }, 410)
  if (!res.ok) return json({ error: 'Bad gateway' }, 502)
  let done: { done?: unknown; expiresIn?: unknown }
  try {
    done = (await res.json()) as typeof done
  } catch {
    return json({ error: 'Bad gateway' }, 502)
  }
  if (done.done !== true) return json({ error: 'Sign-in pending' }, 409)
  const tokenTtl = typeof done.expiresIn === 'number' && done.expiresIn > 0 ? done.expiresIn : EDGE_SESSION_MAX_TTL_S
  const ttl = edgeSessionTtlS(tokenTtl)
  const session = await signServiceNowSession({ m: 'oauth', sid, po: admitted.parentOrigin }, admitted.secret, ttl)
  return json({ session, expiresIn: ttl }, 200)
}

/**
 * POST /session/service {parentOrigin}: an origin-bound session for the service-credential modes. The Origin and
 * Sec-Fetch-Site checks keep other web pages out but do not authenticate the caller (a non-browser client can forge
 * them), so anyone who can reach the edge gets the shared identity: these modes need Access or an IP allowlist in front.
 */
export async function handleServiceSession(request: Request, env: ServiceNowEdgeEnv): Promise<Response> {
  const refused = wrongMode(env, isServiceMode)
  if (refused) return refused
  const admitted = await admit(request, env)
  if (admitted instanceof Response) return admitted
  const session = await signServiceNowSession({ m: 'svc', po: admitted.parentOrigin }, admitted.secret, EDGE_SESSION_MAX_TTL_S)
  return json({ session, expiresIn: EDGE_SESSION_MAX_TTL_S }, 200)
}

/** GET /session/info: which mint route the SPA should use. No secrets, no session needed. */
export function handleSessionInfo(env: ServiceNowEdgeEnv): Response {
  const mode = authMode(env)
  if (!mode) return json({ error: 'Proxy misconfigured: SERVICENOW_AUTH_MODE' }, 500)
  return json({ mode, perUserHistory: isUserTokenMode(mode) }, 200)
}
