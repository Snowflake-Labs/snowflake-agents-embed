// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The Sigma edge session: an encrypted handle the extension sends as X-Edge-Session on /api.
//
// OAuth modes: minted only once the server's broker reports the sign-in done; it carries the
// broker sid, which the edge (not the browser) forwards as X-User-Access-Token.
// Service modes: Sigma Extensions offer no identity token, so the session only proves the
// caller passed the origin gate. It is bound to that origin, expires within an hour, and every
// session dies when EDGE_SESSION_SECRET is rotated.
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
import { isAllowedOrigin, type SigmaEdgeEnv } from './origin'

export { EDGE_SESSION_HEADER }

const ISSUER = 'agents-embed-sigma-edge'
const MAX_SESSION_BODY = 4096

export type SigmaSession = { m: 'oauth'; sid: string } | { m: 'svc'; origin: string }

const codec = createEdgeSessionCodec<SigmaSession>({
  issuer: ISSUER,
  salt: ISSUER,
  info: 'edge-session/v1',
  encode: (s) => (s.m === 'oauth' ? { m: 'oauth', sft: s.sid } : { m: 'svc', o: s.origin }),
  decode: (p) => {
    if (p.m === 'oauth' && typeof p.sft === 'string' && p.sft) return { m: 'oauth', sid: p.sft }
    if (p.m === 'svc' && typeof p.o === 'string' && p.o) return { m: 'svc', origin: p.o }
    return null
  },
})

export const signSigmaSession = codec.sign
export const openSigmaSession = codec.open

export function isOAuthMode(mode: string | undefined): boolean {
  return mode === 'snowflake-oauth' || mode === 'external-oauth'
}

export function isServiceMode(mode: string | undefined): boolean {
  return mode === 'pat' || mode === 'local-pat' || mode === 'keypair-service'
}

/** `optional` (the default) still accepts sessionless /api calls; anything else requires a session. */
export function sessionRequired(env: Pick<SigmaEdgeEnv, 'SIGMA_EDGE_SESSION'>): boolean {
  // Required unless explicitly opted out: `optional` is the legacy pre-session rollout setting.
  return env.SIGMA_EDGE_SESSION?.trim() !== 'optional'
}

const json = (body: unknown, status: number) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

/** Shared preconditions: config, secret, an allow-listed (non-null) Origin and a small body. */
async function admit(request: Request, env: SigmaEdgeEnv): Promise<{ origin: string; body: string } | Response> {
  const misconfigured = missingSpcsConfig(env)
  if (misconfigured) return misconfigured
  if (!env.EDGE_SESSION_SECRET) {
    return json({ error: 'Proxy misconfigured: missing EDGE_SESSION_SECRET' }, 500)
  }
  const origin = request.headers.get('Origin')
  if (!origin || origin === 'null' || !isAllowedOrigin(origin, new URL(request.url), env)) {
    return json({ error: 'Forbidden origin' }, 403)
  }
  try {
    return { origin, body: await readTextCapped(request, MAX_SESSION_BODY) }
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      return Response.json({ error: 'Payload too large' }, { status: 413, headers: { Connection: 'close' } })
    }
    throw err
  }
}

/** POST /session/oauth {sid, code?}: mint a session once the broker reports the sign-in done. */
export async function handleOAuthSession(request: Request, env: SigmaEdgeEnv, rt: EdgeRuntime): Promise<Response> {
  if (isServiceMode(env.SIGMA_AUTH_MODE)) return json({ error: 'Not available in this auth mode' }, 409)
  const admitted = await admit(request, env)
  if (admitted instanceof Response) return admitted

  let parsed: { sid?: unknown; code?: unknown }
  try {
    parsed = JSON.parse(admitted.body) as typeof parsed
  } catch {
    return json({ error: 'Bad request' }, 400)
  }
  const { sid, code } = parsed
  if (typeof sid !== 'string' || !sid) return json({ error: 'Bad request' }, 400)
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
  const session = await signSigmaSession({ m: 'oauth', sid }, env.EDGE_SESSION_SECRET as string, ttl)
  return json({ session, expiresIn: ttl }, 200)
}

/** POST /session/service: mint an origin-bound session for the service-credential modes. */
export async function handleServiceSession(request: Request, env: SigmaEdgeEnv): Promise<Response> {
  if (isOAuthMode(env.SIGMA_AUTH_MODE)) return json({ error: 'Not available in this auth mode' }, 409)
  const admitted = await admit(request, env)
  if (admitted instanceof Response) return admitted
  const ttl = EDGE_SESSION_MAX_TTL_S
  const session = await signSigmaSession({ m: 'svc', origin: admitted.origin }, env.EDGE_SESSION_SECRET as string, ttl)
  return json({ session, expiresIn: ttl }, 200)
}
