// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// SAP Build Work Zone (BTP): the managed approuter forwards the signed-in user's XSUAA access token to POST /session/xsuaa.
// The edge verifies it against a pinned JWKS (static, so a Worker never fetches keys from the identity service), maps the
// user like /session/jwt, and answers with a 60 s single-use handoff. The SPA then posts the handoff to /session/jwt,
// the same call the launchpad uses, so everything after the mint is identical on every SAP surface.
import { createLocalJWKSet, decodeJwt, jwtVerify, type JSONWebKeySet } from 'jose'
import { createEdgeSessionCodec } from '@snowflake-agents-embed/edge-core/edge-session'
import { missingSpcsConfig } from '@snowflake-agents-embed/edge-core/api-proxy'
import { looksLikeJwt } from './abap-jwt'
import { parseUserMap, resolveLogin } from './identity'
import { authMode, isUserTokenMode, type SapEdgeEnv } from './origin'

const HANDOFF_ISSUER = 'agents-embed-sap-edge-handoff'
export const HANDOFF_TTL_S = 60
const CLOCK_TOLERANCE_S = 30
/** XSUAA access tokens last 12 hours by default; anything longer is not one the app asked for. */
const MAX_TOKEN_LIFETIME_S = 24 * 3600
const REPLAY_MAX = 10_000

export interface Handoff {
  /** Mapped Snowflake LOGIN_NAME. */
  login: string
  /** Per-user key, `XSUAA/<origin>/<USER_NAME>`. */
  key: string
  jti: string
}

const codec = createEdgeSessionCodec<Handoff>({
  issuer: HANDOFF_ISSUER,
  salt: HANDOFF_ISSUER,
  info: 'handoff/v1',
  encode: (h) => ({ login: h.login, key: h.key, jti: h.jti }),
  decode: (p) => (typeof p.login === 'string' && p.login && typeof p.key === 'string' && p.key && typeof p.jti === 'string' && p.jti
    ? { login: p.login, key: p.key, jti: p.jti }
    : null),
})

const used = new Map<string, number>()

/** A handoff opens once: the second presentation of the same jti is refused. */
export async function openHandoff(token: string, secret: string, nowS = Math.floor(Date.now() / 1000)): Promise<Handoff | null> {
  const handoff = await codec.open(token, secret)
  if (!handoff) return null
  const until = used.get(handoff.jti)
  if (until !== undefined && until > nowS) return null
  used.delete(handoff.jti)
  used.set(handoff.jti, nowS + HANDOFF_TTL_S + CLOCK_TOLERANCE_S)
  while (used.size > REPLAY_MAX) used.delete(used.keys().next().value as string)
  return handoff
}

export function resetHandoffCache(): void {
  used.clear()
}

/** A JWE compact token (five parts): the shape of a handoff, which /session/jwt tells apart from an ABAP JWT. */
export const looksLikeHandoff = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= 8192 && /^[\w-]+\.[\w-]*\.[\w-]+\.[\w-]+\.[\w-]+$/.test(v)

export function parseJwks(raw: string | undefined): JSONWebKeySet | null {
  if (!raw?.trim()) return null
  try {
    const v = JSON.parse(raw) as { keys?: unknown }
    if (!v || !Array.isArray(v.keys) || !v.keys.length) return null
    return v as JSONWebKeySet
  } catch {
    return null
  }
}

export type XsuaaVerdict =
  | { ok: true; userName: string; origin: string; email: string | null }
  | { ok: false; reason: 'misconfigured' | 'invalid' }

/** Verifies an XSUAA user token: signature (pinned JWKS), `iss`, audience, expiry and, if set, a required scope. */
export async function verifyXsuaaToken(token: string, env: SapEdgeEnv, nowMs = Date.now()): Promise<XsuaaVerdict> {
  const jwks = parseJwks(env.SAP_XSUAA_JWKS)
  const issuer = env.SAP_XSUAA_ISSUER?.trim()
  const audience = env.SAP_XSUAA_AUDIENCE?.trim()
  if (!jwks || !issuer || !audience) return { ok: false, reason: 'misconfigured' }
  try {
    const { payload } = await jwtVerify(token, createLocalJWKSet(jwks), {
      algorithms: ['RS256'],
      issuer,
      clockTolerance: CLOCK_TOLERANCE_S,
      currentDate: new Date(nowMs),
      requiredClaims: ['exp', 'iat', 'user_name'],
    })
    // XSUAA puts the client id and every granted xsappname in `aud`; client_id/cid is the fallback.
    const aud = Array.isArray(payload.aud) ? payload.aud : payload.aud ? [payload.aud] : []
    const audiences = [...aud, payload.cid, payload.client_id].filter((a): a is string => typeof a === 'string')
    if (!audiences.includes(audience)) return { ok: false, reason: 'invalid' }
    const { exp, iat, user_name: userName, origin, email, scope } = payload as Record<string, unknown>
    if (typeof exp !== 'number' || typeof iat !== 'number' || exp - iat > MAX_TOKEN_LIFETIME_S) return { ok: false, reason: 'invalid' }
    if (typeof userName !== 'string' || !userName.trim()) return { ok: false, reason: 'invalid' }
    const needed = env.SAP_XSUAA_SCOPE?.trim()
    if (needed && !(Array.isArray(scope) && scope.includes(needed))) return { ok: false, reason: 'invalid' }
    return {
      ok: true,
      userName: userName.trim(),
      origin: typeof origin === 'string' && /^[\w.-]{1,64}$/.test(origin) ? origin : 'default',
      email: typeof email === 'string' && email ? email : null,
    }
  } catch {
    return { ok: false, reason: 'invalid' }
  }
}

const json = (body: unknown, status: number) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

/**
 * POST /session/xsuaa with `Authorization: Bearer <XSUAA token>`: the call comes from the Work Zone approuter, not a browser
 * on this origin, so there is no Origin gate; the bearer token is the only credential and nothing ambient (cookies) counts.
 */
export async function handleXsuaaSession(request: Request, env: SapEdgeEnv): Promise<Response> {
  if (!isUserTokenMode(authMode(env))) return json({ error: 'Not available in this auth mode' }, 409)
  const misconfigured = missingSpcsConfig(env)
  if (misconfigured) return misconfigured
  if (!env.EDGE_SESSION_SECRET) return json({ error: 'Proxy misconfigured: missing EDGE_SESSION_SECRET' }, 500)
  const m = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(request.headers.get('Authorization') ?? '')
  if (!m || !looksLikeJwt(m[1])) return json({ error: 'Invalid token' }, 401)
  const userMap = parseUserMap(env.SAP_USER_MAP)
  if (!userMap) return json({ error: 'Proxy misconfigured: SAP_USER_MAP' }, 500)
  // Cheap structural check before any crypto: the unverified claims are never used for more than that.
  try { decodeJwt(m[1]) } catch { return json({ error: 'Invalid token' }, 401) }
  const verdict = await verifyXsuaaToken(m[1], env)
  if (!verdict.ok) {
    return verdict.reason === 'misconfigured' ? json({ error: 'Proxy misconfigured: token verification' }, 500) : json({ error: 'Invalid token' }, 401)
  }
  const login = resolveLogin(
    { sid: 'XSUAA', client: verdict.origin, sub: verdict.userName, email: verdict.email },
    userMap,
    env.SAP_MAP_EMAIL === '1',
  )
  if (!login.ok) return json({ error: 'Your user is not mapped to a Snowflake user', reason: login.reason }, 403)
  const token = await codec.sign({ login: login.login, key: login.key, jti: crypto.randomUUID() }, env.EDGE_SESSION_SECRET, HANDOFF_TTL_S)
  return json({ handoff: token, expiresIn: HANDOFF_TTL_S }, 200)
}
