// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The SAP edge session: an encrypted handle the /embed/ SPA sends as X-Edge-Session on /api.
//
// Every session is bound to the parent origin (`po`, an SAP origin) that framed the SPA, checked against
// ALLOWED_ORIGIN at mint and again on every proxied call, so removing an origin ends its sessions.
// external-oauth: minted from the ABAP-signed JWT the edge verified. The edge maps the SAP user to a Snowflake
// LOGIN_NAME, signs its own short-lived External OAuth token for it and seals that into the session; only the
// edge forwards it as X-User-Access-Token. The session never outlives it.
// Service modes: the page has no identity the edge can check, so the session only proves the caller passed
// the origin gate. It expires within an hour and dies when EDGE_SESSION_SECRET is rotated.
import {
  createEdgeSessionCodec,
  EDGE_SESSION_HEADER,
  EDGE_SESSION_MAX_TTL_S,
  edgeSessionTtlS,
} from '@snowflake-agents-embed/edge-core/edge-session'
import { missingSpcsConfig } from '@snowflake-agents-embed/edge-core/api-proxy'
import { BodyTooLargeError, readTextCapped } from '@snowflake-agents-embed/edge-core/body-limit'
import { looksLikeJwt, verifyAbapJwt } from './abap-jwt'
import { looksLikeHandoff, openHandoff } from './xsuaa'
import { parseUserMap, resolveLogin } from './identity'
import { sapIssuer } from './issuer'
import {
  authMode,
  isParentOrigin,
  isSameOriginCall,
  isServiceMode,
  isUserTokenMode,
  type SapAuthMode,
  type SapEdgeEnv,
} from './origin'

export { EDGE_SESSION_HEADER }

const ISSUER = 'agents-embed-sap-edge'
const MAX_SESSION_BODY = 8192

export type SapSession =
  | { m: 'user'; tok: string; po: string; u: string }
  | { m: 'svc'; po: string }

const codec = createEdgeSessionCodec<SapSession>({
  issuer: ISSUER,
  salt: ISSUER,
  info: 'edge-session/v1',
  encode: (s) => (s.m === 'user' ? { m: 'user', tok: s.tok, po: s.po, u: s.u } : { m: 'svc', po: s.po }),
  decode: (p) => {
    if (typeof p.po !== 'string' || !p.po) return null
    if (p.m === 'svc') return { m: 'svc', po: p.po }
    if (p.m === 'user' && typeof p.tok === 'string' && p.tok && typeof p.u === 'string' && p.u) {
      return { m: 'user', tok: p.tok, po: p.po, u: p.u }
    }
    return null
  },
})

export const signSapSession = codec.sign
export const openSapSession = codec.open

export const json = (body: unknown, status: number) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

interface Admitted {
  parentOrigin: string
  body: Record<string, unknown>
  secret: string
}

/**
 * Shared mint preconditions: config, secret, a same-origin browser call, a small JSON body, and a
 * `parentOrigin` on the ALLOWED_ORIGIN allowlist.
 */
async function admit(request: Request, env: SapEdgeEnv): Promise<Admitted | Response> {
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
function wrongMode(env: SapEdgeEnv, allowed: (m: SapAuthMode | null) => boolean): Response | null {
  return allowed(authMode(env)) ? null : json({ error: 'Not available in this auth mode' }, 409)
}

const JWT_FAILURE = {
  misconfigured: ['Proxy misconfigured: token verification', 500],
  invalid: ['Invalid token', 401],
  expiring: ['Token expires too soon', 401],
  replayed: ['Token already used', 401],
} as const

/** Mint the edge's own External OAuth token for `login` and seal it into an origin-bound session. */
async function mintUserSession(env: SapEdgeEnv, admitted: Admitted, login: string, key: string): Promise<Response> {
  const issuer = sapIssuer(env)
  if (typeof issuer === 'string') return json({ error: `Proxy misconfigured: ${issuer}` }, 500)
  const minted = await issuer.issuer.mint(login, issuer.role)
  const ttl = edgeSessionTtlS(minted.expiresInS)
  const session = await signSapSession({ m: 'user', tok: minted.token, po: admitted.parentOrigin, u: key }, admitted.secret, ttl)
  return json({ session, expiresIn: ttl }, 200)
}

/**
 * POST /session/jwt {token, parentOrigin}: verify the ABAP JWT (or a Work Zone handoff from /session/xsuaa), map the user
 * and seal an origin-bound session.
 */
export async function handleJwtSession(request: Request, env: SapEdgeEnv): Promise<Response> {
  const refused = wrongMode(env, isUserTokenMode)
  if (refused) return refused
  const admitted = await admit(request, env)
  if (admitted instanceof Response) return admitted
  const token = admitted.body.token
  if (looksLikeHandoff(token)) {
    const handoff = await openHandoff(token, admitted.secret)
    if (!handoff) return json({ error: JWT_FAILURE.invalid[0] }, JWT_FAILURE.invalid[1])
    return mintUserSession(env, admitted, handoff.login, handoff.key)
  }
  if (!looksLikeJwt(token)) return json({ error: JWT_FAILURE.invalid[0] }, JWT_FAILURE.invalid[1])
  const verdict = await verifyAbapJwt(token, env)
  if (!verdict.ok) return json({ error: JWT_FAILURE[verdict.reason][0] }, JWT_FAILURE[verdict.reason][1])

  const userMap = parseUserMap(env.SAP_USER_MAP)
  if (!userMap) return json({ error: 'Proxy misconfigured: SAP_USER_MAP' }, 500)
  const login = resolveLogin(
    { sid: verdict.jwt.sid, client: verdict.jwt.client, sub: verdict.jwt.sub, email: verdict.jwt.email },
    userMap,
    env.SAP_MAP_EMAIL === '1',
  )
  if (!login.ok) return json({ error: 'Your SAP user is not mapped to a Snowflake user', reason: login.reason }, 403)
  return mintUserSession(env, admitted, login.login, login.key)
}

/**
 * POST /session/service {parentOrigin}: an origin-bound session for the service-credential modes. The Origin and
 * Sec-Fetch-Site checks keep other web pages out but do not authenticate the caller (a non-browser client can forge
 * them), so anyone who can reach the edge gets the shared identity: these modes need Access or an IP allowlist in front.
 */
export async function handleServiceSession(request: Request, env: SapEdgeEnv): Promise<Response> {
  const refused = wrongMode(env, isServiceMode)
  if (refused) return refused
  const admitted = await admit(request, env)
  if (admitted instanceof Response) return admitted
  const session = await signSapSession({ m: 'svc', po: admitted.parentOrigin }, admitted.secret, EDGE_SESSION_MAX_TTL_S)
  return json({ session, expiresIn: EDGE_SESSION_MAX_TTL_S }, 200)
}

/** GET /session/info: which mint route the SPA should use. No secrets, no session needed. */
export function handleSessionInfo(env: SapEdgeEnv): Response {
  const mode = authMode(env)
  if (!mode) return json({ error: 'Proxy misconfigured: SAP_AUTH_MODE' }, 500)
  return json({ mode, perUserHistory: isUserTokenMode(mode) }, 200)
}
