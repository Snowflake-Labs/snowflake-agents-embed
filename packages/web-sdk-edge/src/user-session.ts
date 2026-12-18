// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// POST /session/jwt and /session/oidc {token, parentOrigin}: verify the bearer, resolve its tenant,
// and seal it into an origin-bound session. The SPA gets the token from the embedder over the bridge.
import { embedderJwtSettings, looksLikeJwt, verifyBearer, type JwtFailure } from './jwt'
import { oidcJwksUrl } from './oidc'
import type { WebSdkEdgeEnv } from './origin'
import { admit, json, mintUserSession, wrongMode, type Admitted } from './session'
import { resolveTenant } from './tenants'

const FAILURE: Record<JwtFailure | 'forbidden', [string, number]> = {
  misconfigured: ['Proxy misconfigured: token verification', 500],
  unavailable: ['Token keys unavailable', 503],
  invalid: ['Invalid token', 401],
  expiring: ['Token expires too soon', 401],
  replayed: ['Token already used', 401],
  forbidden: ['Token is not valid for this tenant or origin', 403],
}

const fail = (reason: keyof typeof FAILURE) => json({ error: FAILURE[reason][0] }, FAILURE[reason][1])

async function mint(
  m: 'jwt' | 'oidc',
  request: Request,
  env: WebSdkEdgeEnv,
  verify: (token: string, admitted: Admitted) => ReturnType<typeof verifyBearer>,
): Promise<Response> {
  const refused = wrongMode(env, (mode) => mode === (m === 'jwt' ? 'embedder-jwt' : 'oidc'))
  if (refused) return refused
  const admitted = await admit(request, env)
  if (admitted instanceof Response) return admitted
  const token = admitted.body.token
  if (!looksLikeJwt(token)) return fail('invalid')
  const verdict = await verify(token, admitted)
  if (!verdict.ok) return fail(verdict.reason)
  const tenant = resolveTenant(verdict.payload, admitted.parentOrigin, env)
  if (!tenant.ok) return fail(tenant.reason)
  return mintUserSession(m, token, admitted, verdict.expiresInS, tenant.tenant)
}

export function handleJwtSession(request: Request, env: WebSdkEdgeEnv): Promise<Response> {
  return mint('jwt', request, env, async (token, { parentOrigin }) => {
    const settings = embedderJwtSettings(env)
    if (!settings) return { ok: false, reason: 'misconfigured' }
    return verifyBearer(token, { ...settings, parentOrigin, replayCheck: true })
  })
}

export function handleOidcSession(request: Request, env: WebSdkEdgeEnv): Promise<Response> {
  return mint('oidc', request, env, async (token, { parentOrigin }) => {
    const jwks = await oidcJwksUrl(env)
    if (!jwks.ok) return jwks
    return verifyBearer(token, {
      key: { jwksUrl: jwks.jwksUrl },
      issuer: (env.WEB_SDK_OIDC_ISSUER as string).trim(),
      audience: (env.WEB_SDK_OIDC_AUDIENCE as string).trim(),
      parentOrigin,
    })
  })
}
