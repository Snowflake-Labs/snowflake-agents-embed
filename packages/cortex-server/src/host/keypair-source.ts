// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { signSnowflakeKeyPairJwt, type SnowflakeCredential } from '../snowflake/credential.js'

const KEYPAIR_JWT_LIFETIME_S = 3600
const KEYPAIR_JWT_REUSE_MS = 30 * 60_000

export interface KeypairSourceOptions {
  account: string
  keypair?: { user: string; privateKeyPem: string }
  now?: () => number
}

/** One key-pair JWT reused for half its life, so a busy host does not sign one per request. */
export function keypairCredentialSource({ account, keypair, now = Date.now }: KeypairSourceOptions): () => Promise<SnowflakeCredential> {
  let cached: { token: string; at: number } | undefined
  return async () => {
    if (!keypair) throw new Error('keypair-service mode without SNOWFLAKE_USER / SNOWFLAKE_PRIVATE_KEY')
    if (!cached || now() - cached.at >= KEYPAIR_JWT_REUSE_MS) {
      const token = await signSnowflakeKeyPairJwt({
        account,
        user: keypair.user,
        privateKeyPem: keypair.privateKeyPem,
        lifetimeS: KEYPAIR_JWT_LIFETIME_S,
      })
      cached = { token, at: now() }
    }
    return { token: cached.token, tokenType: 'KEYPAIR_JWT' }
  }
}
