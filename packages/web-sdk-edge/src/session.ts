// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The web-sdk edge session: an encrypted handle the /embed/ SPA sends as X-Edge-Session on /api.
//
// Every session is bound to the parent origin (`po`) that framed the SPA, checked against
// ALLOWED_EMBED_ORIGINS at mint and again on every proxied call, so removing an origin ends its sessions.
// embedder-jwt / oidc: minted from a token the edge verified; the token stays in the session and only
// the edge forwards it as X-User-Access-Token. The session never outlives it.
// Service modes: the page has no identity the edge can check, so the session only proves the caller
// passed the origin gate. It expires within an hour and dies when EDGE_SESSION_SECRET is rotated.
import {
  createEdgeSessionCodec,
  EDGE_SESSION_HEADER,
  EDGE_SESSION_MAX_TTL_S,
  edgeSessionTtlS,
} from '@snowflake-agents-embed/edge-core/edge-session'
import { missingSpcsConfig } from '@snowflake-agents-embed/edge-core/api-proxy'
import { BodyTooLargeError, readTextCapped } from '@snowflake-agents-embed/edge-core/body-limit'
import {
  authMode,
  isEmbedOrigin,
  isSameOriginCall,
  isServiceMode,
  isUserTokenMode,
  type WebSdkAuthMode,
  type WebSdkEdgeEnv,
} from './origin'

export { EDGE_SESSION_HEADER }

const ISSUER = 'agents-embed-web-sdk-edge'
const MAX_SESSION_BODY = 8192

export type WebSdkSession =
  | { m: 'jwt' | 'oidc'; tok: string; po: string; tenant?: string }
  | { m: 'svc'; po: string }

const codec = createEdgeSessionCodec<WebSdkSession>({
  issuer: ISSUER,
  salt: ISSUER,
  info: 'edge-session/v1',
  encode: (s) => (s.m === 'svc' ? { m: 'svc', po: s.po } : { m: s.m, tok: s.tok, po: s.po, ...(s.tenant ? { t: s.tenant } : {}) }),
  decode: (p) => {
    if (typeof p.po !== 'string' || !p.po) return null
    if (p.m === 'svc') return { m: 'svc', po: p.po }
    if ((p.m === 'jwt' || p.m === 'oidc') && typeof p.tok === 'string' && p.tok) {
      if (p.t !== undefined && typeof p.t !== 'string') return null
      return { m: p.m, tok: p.tok, po: p.po, ...(p.t ? { tenant: p.t } : {}) }
    }
    return null
  },
})

export const signWebSdkSession = codec.sign
export const openWebSdkSession = codec.open

export const json = (body: unknown, status: number) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

export interface Admitted {
  parentOrigin: string
  body: Record<string, unknown>
  secret: string
}

/**
 * Shared mint preconditions: config, secret, a same-origin browser call, a small JSON body, and a
 * `parentOrigin` on the embed allowlist.
 */
export async function admit(request: Request, env: WebSdkEdgeEnv): Promise<Admitted | Response> {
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
  if (typeof parentOrigin !== 'string' || !isEmbedOrigin(parentOrigin, env)) {
    return json({ error: 'Forbidden parent origin' }, 403)
  }
  return { parentOrigin, body: body as Record<string, unknown>, secret: env.EDGE_SESSION_SECRET }
}

/** 409 unless the configured mode is one of `allowed`. */
export function wrongMode(env: WebSdkEdgeEnv, allowed: (m: WebSdkAuthMode | null) => boolean): Response | null {
  return allowed(authMode(env)) ? null : json({ error: 'Not available in this auth mode' }, 409)
}

/** Seals a verified user token. `expiresInS` is the token's remaining life. */
export async function mintUserSession(
  m: 'jwt' | 'oidc',
  tok: string,
  admitted: Admitted,
  expiresInS: number,
  tenant?: string,
): Promise<Response> {
  const ttl = edgeSessionTtlS(expiresInS)
  const session = await signWebSdkSession(
    { m, tok, po: admitted.parentOrigin, ...(tenant ? { tenant } : {}) },
    admitted.secret,
    ttl,
  )
  return json({ session, expiresIn: ttl }, 200)
}

/** POST /session/service {parentOrigin}: an origin-bound session for the service-credential modes. */
export async function handleServiceSession(request: Request, env: WebSdkEdgeEnv): Promise<Response> {
  const refused = wrongMode(env, isServiceMode)
  if (refused) return refused
  const admitted = await admit(request, env)
  if (admitted instanceof Response) return admitted
  const session = await signWebSdkSession({ m: 'svc', po: admitted.parentOrigin }, admitted.secret, EDGE_SESSION_MAX_TTL_S)
  return json({ session, expiresIn: EDGE_SESSION_MAX_TTL_S }, 200)
}

/** GET /session/info: which mint route the SPA should use. No secrets, no session needed. */
export function handleSessionInfo(env: WebSdkEdgeEnv): Response {
  const mode = authMode(env)
  if (!mode) return json({ error: 'Proxy misconfigured: WEB_SDK_AUTH_MODE' }, 500)
  return json({ mode, perUserHistory: isUserTokenMode(mode) }, 200)
}
