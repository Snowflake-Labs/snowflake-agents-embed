// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Verifies the RS256 JWT the Apex controller signs with the org certificate. The edge checks it
// before sealing it into the session (defense in depth: Snowflake verifies it again).
import { importSPKI, jwtVerify } from 'jose'
import type { SalesforceEdgeEnv } from './origin'

const MIN_REMAINING_S = 60
const CLOCK_TOLERANCE_S = 30

export interface VerifiedJwt {
  sub: string
  /** Seconds until the token expires. */
  expiresInS: number
}

export type JwtVerdict = { ok: true; jwt: VerifiedJwt } | { ok: false; reason: 'misconfigured' | 'invalid' | 'expiring' }

/** Looks like a JWS compact token; cheap pre-check before any crypto. */
export function looksLikeJwt(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 8192 && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(value)
}

export async function verifySalesforceJwt(token: string, env: SalesforceEdgeEnv, nowMs = Date.now()): Promise<JwtVerdict> {
  const pem = env.SALESFORCE_JWT_PUBLIC_KEY?.replace(/\\n/g, '\n')
  if (!pem || !env.SALESFORCE_JWT_ISSUER || !env.SALESFORCE_JWT_AUDIENCE) return { ok: false, reason: 'misconfigured' }
  let key
  try {
    key = await importSPKI(pem, 'RS256')
  } catch {
    return { ok: false, reason: 'misconfigured' }
  }
  try {
    const { payload } = await jwtVerify(token, key, {
      algorithms: ['RS256'],
      issuer: env.SALESFORCE_JWT_ISSUER,
      audience: env.SALESFORCE_JWT_AUDIENCE,
      clockTolerance: CLOCK_TOLERANCE_S,
      currentDate: new Date(nowMs),
      requiredClaims: ['exp', 'sub'],
    })
    if (typeof payload.sub !== 'string' || !payload.sub || typeof payload.exp !== 'number') {
      return { ok: false, reason: 'invalid' }
    }
    const expiresInS = Math.floor(payload.exp - nowMs / 1000)
    if (expiresInS < MIN_REMAINING_S) return { ok: false, reason: 'expiring' }
    return { ok: true, jwt: { sub: payload.sub, expiresInS } }
  } catch {
    return { ok: false, reason: 'invalid' }
  }
}
