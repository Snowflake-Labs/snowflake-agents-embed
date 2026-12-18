// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { exportSPKI, generateKeyPair, SignJWT, type KeyLike } from 'jose'

export const ISSUER = 'https://dev1.service-now.com'
export const AUDIENCE = 'https://acct.snowflakecomputing.com'

export interface TestKeys {
  publicPem: string
  privateKey: KeyLike
}

export async function makeKeys(): Promise<TestKeys> {
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true })
  return { publicPem: await exportSPKI(publicKey), privateKey }
}

export async function signJwt(
  keys: Pick<TestKeys, 'privateKey'>,
  over: { iss?: string; aud?: string; sub?: string | null; expInS?: number; iatAgoS?: number; jti?: string } = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const jwt = new SignJWT({ scp: 'session:role:AGENT_ROLE' })
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(over.iss ?? ISSUER)
    .setAudience(over.aud ?? AUDIENCE)
    .setIssuedAt(now - (over.iatAgoS ?? 0))
    .setExpirationTime(now + (over.expInS ?? 300))
  if (over.jti) jwt.setJti(over.jti)
  if (over.sub !== null) jwt.setSubject(over.sub ?? 'ada@example.com')
  return jwt.sign(keys.privateKey)
}
