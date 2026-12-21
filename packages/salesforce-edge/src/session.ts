// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The Salesforce edge session: an encrypted handle the SPA sends as X-Edge-Session on /api.
//
// external-oauth: minted from the Apex-signed JWT after the edge verifies it; the JWT stays in
// the session and only the edge forwards it as X-User-Access-Token. The session never outlives it.
// Service modes (pat, keypair-service, local-pat): the page has no identity the edge can check, so
// the session only proves the caller passed the origin gate. It is bound to that origin, expires
// within an hour, and every session dies when EDGE_SESSION_SECRET is rotated.
import {
  createEdgeSessionCodec,
  EDGE_SESSION_HEADER,
  EDGE_SESSION_MAX_TTL_S,
  edgeSessionTtlS,
} from '@snowflake-agents-embed/edge-core/edge-session'
import { missingSpcsConfig } from '@snowflake-agents-embed/edge-core/api-proxy'
import { BodyTooLargeError, readTextCapped } from '@snowflake-agents-embed/edge-core/body-limit'
import { looksLikeJwt, verifySalesforceJwt } from './jwt'
import { isAllowedOrigin, isOAuthMode, isServiceMode, type SalesforceEdgeEnv } from './origin'

export { EDGE_SESSION_HEADER }

const ISSUER = 'agents-embed-salesforce-edge'
const MAX_SESSION_BODY = 8192

export type SalesforceSession = { m: 'jwt'; jwt: string; origin: string } | { m: 'svc'; origin: string }

const codec = createEdgeSessionCodec<SalesforceSession>({
  issuer: ISSUER,
  salt: ISSUER,
  info: 'edge-session/v1',
  encode: (s) => (s.m === 'jwt' ? { m: 'jwt', j: s.jwt, o: s.origin } : { m: 'svc', o: s.origin }),
  decode: (p) => {
    if (typeof p.o !== 'string' || !p.o) return null
    if (p.m === 'jwt' && typeof p.j === 'string' && p.j) return { m: 'jwt', jwt: p.j, origin: p.o }
    if (p.m === 'svc') return { m: 'svc', origin: p.o }
    return null
  },
})

export const signSalesforceSession = codec.sign
export const openSalesforceSession = codec.open

const json = (body: unknown, status: number) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

/** Shared preconditions: config, secret, an allow-listed (non-null) Origin and a small body. */
async function admit(request: Request, env: SalesforceEdgeEnv): Promise<{ origin: string; body: string } | Response> {
  const misconfigured = missingSpcsConfig(env)
  if (misconfigured) return misconfigured
  if (!env.EDGE_SESSION_SECRET) return json({ error: 'Proxy misconfigured: missing EDGE_SESSION_SECRET' }, 500)
  const origin = request.headers.get('Origin')
  if (!origin || !isAllowedOrigin(origin, new URL(request.url), env)) return json({ error: 'Forbidden origin' }, 403)
  try {
    return { origin, body: await readTextCapped(request, MAX_SESSION_BODY) }
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      return Response.json({ error: 'Payload too large' }, { status: 413, headers: { Connection: 'close' } })
    }
    throw err
  }
}

/** POST /session/jwt {jwt}: verify the Apex-signed JWT and mint a session that carries it. */
export async function handleJwtSession(request: Request, env: SalesforceEdgeEnv): Promise<Response> {
  if (!isOAuthMode(env.SALESFORCE_AUTH_MODE)) return json({ error: 'Not available in this auth mode' }, 409)
  const admitted = await admit(request, env)
  if (admitted instanceof Response) return admitted

  let jwt: unknown
  try {
    jwt = (JSON.parse(admitted.body) as { jwt?: unknown }).jwt
  } catch {
    return json({ error: 'Bad request' }, 400)
  }
  if (!looksLikeJwt(jwt)) return json({ error: 'Bad request' }, 400)

  const verdict = await verifySalesforceJwt(jwt, env)
  if (!verdict.ok) {
    if (verdict.reason === 'misconfigured') return json({ error: 'Proxy misconfigured: Salesforce JWT settings' }, 500)
    return json({ error: verdict.reason === 'expiring' ? 'Token expiring' : 'Invalid token' }, 401)
  }
  const ttl = edgeSessionTtlS(verdict.jwt.expiresInS)
  const session = await signSalesforceSession(
    { m: 'jwt', jwt, origin: admitted.origin },
    env.EDGE_SESSION_SECRET as string,
    ttl,
  )
  return json({ session, expiresIn: ttl }, 200)
}

/** POST /session/service: mint an origin-bound session for the service-credential modes. */
export async function handleServiceSession(request: Request, env: SalesforceEdgeEnv): Promise<Response> {
  if (!isServiceMode(env.SALESFORCE_AUTH_MODE)) return json({ error: 'Not available in this auth mode' }, 409)
  const admitted = await admit(request, env)
  if (admitted instanceof Response) return admitted
  const session = await signSalesforceSession(
    { m: 'svc', origin: admitted.origin },
    env.EDGE_SESSION_SECRET as string,
    EDGE_SESSION_MAX_TTL_S,
  )
  return json({ session, expiresIn: EDGE_SESSION_MAX_TTL_S }, 200)
}
