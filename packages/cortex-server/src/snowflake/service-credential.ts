// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { readFile } from 'node:fs/promises'
import type { SnowflakeCredential } from './credential.js'

export const SPCS_TOKEN_PATH = '/snowflake/session/token'
const REREAD_MS = 60_000

/** `spcs` marks the SPCS session token, which Snowflake accepts only on the internal SNOWFLAKE_HOST. */
export type ServiceCredential = SnowflakeCredential & { spcs?: true }

/**
 * The service's own credential for the state table: the SPCS session token (rotated by SPCS
 * in place, so it is re-read every minute), else SNOWFLAKE_PAT outside SPCS.
 */
export function serviceCredentialSource(opts: {
  pat?: string
  path?: string
  readToken?: (path: string) => Promise<string>
  now?: () => number
}): () => Promise<ServiceCredential> {
  const path = opts.path ?? SPCS_TOKEN_PATH
  const read = opts.readToken ?? ((p: string) => readFile(p, 'utf8'))
  const now = opts.now ?? Date.now
  let cached: { cred: ServiceCredential; at: number } | undefined
  return async () => {
    if (cached && now() - cached.at < REREAD_MS) return cached.cred
    try {
      const token = (await read(path)).trim()
      if (token) {
        cached = { cred: { token, tokenType: 'OAUTH', spcs: true }, at: now() }
        return cached.cred
      }
    } catch {
      // not running in SPCS
    }
    if (opts.pat) return { token: opts.pat, tokenType: 'PROGRAMMATIC_ACCESS_TOKEN' }
    throw new Error('No service credential: no SPCS session token and SNOWFLAKE_PAT is unset')
  }
}
