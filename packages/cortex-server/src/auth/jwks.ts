// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { createRemoteJWKSet, type JWTVerifyGetKey } from 'jose'

const cache = new Map<string, JWTVerifyGetKey>()

/**
 * One remote key set per JWKS URL for the process (or Worker isolate), so every validator
 * against the same issuer shares jose's key cache and cooldown instead of refetching.
 */
export function remoteJwks(url: string | URL): JWTVerifyGetKey {
  const key = String(url)
  let jwks = cache.get(key)
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(key))
    cache.set(key, jwks)
  }
  return jwks
}
