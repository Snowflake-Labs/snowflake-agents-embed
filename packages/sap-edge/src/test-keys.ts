// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { exportPKCS8, exportSPKI, generateKeyPair, SignJWT, type KeyLike } from 'jose'

export const ISSUER = 'sap:S4H/100'
export const AUDIENCE = 'https://edge.example'
export const KID = 'k1'

export interface TestKeys {
  publicPem: string
  privateKey: KeyLike
}

export async function makeKeys(): Promise<TestKeys> {
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true })
  return { publicPem: await exportSPKI(publicKey), privateKey }
}

/** A PKCS#8 PEM for the edge's own External OAuth issuer. */
export async function makeIssuerPem(): Promise<string> {
  const { privateKey } = await generateKeyPair('RS256', { modulusLength: 2048, extractable: true })
  return exportPKCS8(privateKey)
}

export interface AbapJwtOverrides {
  iss?: string
  aud?: string
  sub?: string | null
  sid?: string | null
  cli?: string | null
  email?: string | null
  kid?: string | null
  expInS?: number
  iatAgoS?: number
  jti?: string | null
}

/** A JWT shaped like the one ICF /sap/bc/zsfagents/jwt signs. */
export async function signAbapJwt(keys: Pick<TestKeys, 'privateKey'>, over: AbapJwtOverrides = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const claims: Record<string, unknown> = {}
  if (over.sid !== null) claims.sid = over.sid ?? 'S4H'
  if (over.cli !== null) claims.cli = over.cli ?? '100'
  if (over.email !== null) claims.email = over.email ?? 'ada@example.com'
  const jwt = new SignJWT(claims)
    .setProtectedHeader(over.kid === null ? { alg: 'RS256' } : { alg: 'RS256', kid: over.kid ?? KID })
    .setIssuer(over.iss ?? ISSUER)
    .setAudience(over.aud ?? AUDIENCE)
    .setIssuedAt(now - (over.iatAgoS ?? 0))
    .setExpirationTime(now + (over.expInS ?? 120))
  if (over.jti !== null) jwt.setJti(over.jti ?? crypto.randomUUID())
  if (over.sub !== null) jwt.setSubject(over.sub ?? 'ALICE')
  return jwt.sign(keys.privateKey)
}

export const issuersJson = (publicPem: string, kid: string | undefined = KID, iss = ISSUER) =>
  JSON.stringify({ [iss]: { keys: [{ ...(kid ? { kid } : {}), publicKey: publicPem }] } })
