// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { importPKCS8, SignJWT } from 'jose'

/** RFC 7523 private_key_jwt client assertion (RS256, 5-minute lifetime) for an OAuth token endpoint. */
export async function buildClientAssertionJwt(
  clientId: string,
  privateKeyPem: string,
  tokenEndpoint: string,
): Promise<string> {
  const key = await importPKCS8(privateKeyPem, 'RS256')
  const now = Math.floor(Date.now() / 1000)
  return new SignJWT({ jti: crypto.randomUUID() })
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(clientId)
    .setSubject(clientId)
    .setAudience(tokenEndpoint)
    .setIssuedAt(now)
    .setExpirationTime(now + 5 * 60)
    .sign(key)
}
