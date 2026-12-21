// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { exportJWK, exportSPKI, generateKeyPair, SignJWT, type JWK, type KeyLike } from 'jose'

export const ISSUER = 'https://portal.example/agents'
export const AUDIENCE = 'snowflake-agents'

export interface TestKeys {
  publicPem: string
  jwk: JWK
  privateKey: KeyLike
  alg: 'RS256' | 'ES256'
}

export async function makeKeys(alg: 'RS256' | 'ES256' = 'RS256'): Promise<TestKeys> {
  const { publicKey, privateKey } = await generateKeyPair(alg, { extractable: true })
  return { publicPem: await exportSPKI(publicKey), jwk: { ...(await exportJWK(publicKey)), alg, kid: 'k1' }, privateKey, alg }
}

export interface Claims {
  iss?: string
  aud?: string
  sub?: string | null
  /** Seconds after iat. */
  expInS?: number
  /** Seconds relative to now. */
  iatOffsetS?: number
  extra?: Record<string, unknown>
}

export async function signJwt(keys: TestKeys, c: Claims = {}): Promise<string> {
  const iat = Math.floor(Date.now() / 1000) + (c.iatOffsetS ?? 0)
  const jwt = new SignJWT({ ...c.extra })
    .setProtectedHeader({ alg: keys.alg, kid: 'k1' })
    .setIssuer(c.iss ?? ISSUER)
    .setAudience(c.aud ?? AUDIENCE)
    .setIssuedAt(iat)
    .setExpirationTime(iat + (c.expInS ?? 600))
  if (c.sub !== null) jwt.setSubject(c.sub ?? 'ada@portal.example')
  return jwt.sign(keys.privateKey)
}
