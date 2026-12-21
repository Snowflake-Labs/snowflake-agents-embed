// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The edge's External OAuth issuer, built from env once per distinct configuration (per isolate / process).
import { createOAuthIssuer, type IssuerKey, type OAuthIssuer } from '@snowflake-agents-embed/edge-core/oauth-issuer'
import type { SapEdgeEnv } from './origin'

export interface SapIssuer {
  issuer: OAuthIssuer
  role: string
}

let cached: { id: string; value: SapIssuer } | null = null

/** The issuer, or the name of the first missing setting. */
export function sapIssuer(env: SapEdgeEnv): SapIssuer | string {
  const required = ['SAP_OAUTH_ISSUER', 'SAP_OAUTH_AUDIENCE', 'SAP_OAUTH_ROLE', 'SAP_OAUTH_KEY_ID', 'SAP_OAUTH_PRIVATE_KEY'] as const
  for (const key of required) if (!env[key]?.trim()) return key
  const keys: [IssuerKey, ...IssuerKey[]] = [{ kid: env.SAP_OAUTH_KEY_ID!.trim(), privateKeyPem: env.SAP_OAUTH_PRIVATE_KEY! }]
  const prevKid = env.SAP_OAUTH_PREVIOUS_KEY_ID?.trim()
  const prevPem = env.SAP_OAUTH_PREVIOUS_PRIVATE_KEY
  if (!!prevKid !== !!prevPem?.trim()) return 'SAP_OAUTH_PREVIOUS_KEY_ID and SAP_OAUTH_PREVIOUS_PRIVATE_KEY together'
  if (prevKid && prevPem) keys.push({ kid: prevKid, privateKeyPem: prevPem })

  const role = env.SAP_OAUTH_ROLE!.trim()
  const id = JSON.stringify([env.SAP_OAUTH_ISSUER, env.SAP_OAUTH_AUDIENCE, role, keys])
  if (cached?.id === id) return cached.value
  try {
    const value = { issuer: createOAuthIssuer({ issuer: env.SAP_OAUTH_ISSUER!.trim(), audience: env.SAP_OAUTH_AUDIENCE!.trim(), keys }), role }
    cached = { id, value }
    return value
  } catch (err) {
    return (err as Error).message
  }
}

export function resetIssuerForTest(): void {
  cached = null
}
