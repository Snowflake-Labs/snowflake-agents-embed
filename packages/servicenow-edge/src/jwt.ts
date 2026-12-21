// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Verifies the RS256 JWT the scoped app signs with sn_auth.GlideJWTAPI (JWT Provider + JWT Keys). The edge
// checks it before sealing it into the session (defense in depth: Snowflake External OAuth verifies it again).
import { importSPKI, jwtVerify } from 'jose'
import type { ServiceNowEdgeEnv } from './origin'

const MIN_REMAINING_S = 60
const CLOCK_TOLERANCE_S = 30
/** The scoped app mints for at most 15 minutes; anything longer is not one of ours. */
const MAX_TTL_S = 900
const REPLAY_MAX = 10_000

export interface VerifiedJwt {
  sub: string
  /** Seconds until the token expires. */
  expiresInS: number
}

export type JwtVerdict =
  | { ok: true; jwt: VerifiedJwt }
  | { ok: false; reason: 'misconfigured' | 'invalid' | 'expiring' | 'replayed' }

/** Looks like a JWS compact token; cheap pre-check before any crypto. */
export function looksLikeJwt(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 8192 && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(value)
}

// Best effort: per process / per isolate, bounded, so a replay on another instance is not caught.
const seen = new Map<string, number>()

function replayed(iss: string, jti: string, exp: number, nowS: number): boolean {
  const id = `${iss}\n${jti}`
  const until = seen.get(id)
  if (until !== undefined && until > nowS) return true
  seen.delete(id)
  seen.set(id, exp)
  while (seen.size > REPLAY_MAX) seen.delete(seen.keys().next().value as string)
  return false
}

export function resetReplayCache(): void {
  seen.clear()
}

export async function verifyServiceNowJwt(token: string, env: ServiceNowEdgeEnv, nowMs = Date.now()): Promise<JwtVerdict> {
  const pem = env.SERVICENOW_JWT_PUBLIC_KEY?.replace(/\\n/g, '\n')
  const issuer = env.SERVICENOW_JWT_ISSUER?.trim()
  const audience = env.SERVICENOW_JWT_AUDIENCE?.trim()
  if (!pem || !issuer || !audience) return { ok: false, reason: 'misconfigured' }
  let key
  try {
    key = await importSPKI(pem, 'RS256')
  } catch {
    return { ok: false, reason: 'misconfigured' }
  }
  try {
    const { payload } = await jwtVerify(token, key, {
      algorithms: ['RS256'],
      issuer,
      audience,
      clockTolerance: CLOCK_TOLERANCE_S,
      currentDate: new Date(nowMs),
      requiredClaims: ['exp', 'sub', 'iat'],
    })
    if (typeof payload.sub !== 'string' || !payload.sub || typeof payload.exp !== 'number' || typeof payload.iat !== 'number') {
      return { ok: false, reason: 'invalid' }
    }
    if (payload.exp - payload.iat > MAX_TTL_S) return { ok: false, reason: 'invalid' }
    const nowS = Math.floor(nowMs / 1000)
    const expiresInS = Math.floor(payload.exp - nowMs / 1000)
    if (expiresInS < MIN_REMAINING_S) return { ok: false, reason: 'expiring' }
    if (typeof payload.jti === 'string' && payload.jti && replayed(issuer, payload.jti, payload.exp, nowS)) {
      return { ok: false, reason: 'replayed' }
    }
    return { ok: true, jwt: { sub: payload.sub, expiresInS } }
  } catch {
    return { ok: false, reason: 'invalid' }
  }
}
