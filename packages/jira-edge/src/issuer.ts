// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The edge's External OAuth issuer, built from env once per distinct configuration (per isolate / process).
import { createOAuthIssuer, type IssuerKey, type OAuthIssuer } from '@snowflake-agents-embed/edge-core/oauth-issuer'
import type { JiraEdgeEnv } from './env'

export interface JiraIssuer {
  issuer: OAuthIssuer
  role: string
}

let cached: { id: string; value: JiraIssuer } | null = null

/** The issuer, or the name of the first missing setting. */
export function jiraIssuer(env: JiraEdgeEnv): JiraIssuer | string {
  const required = ['JIRA_OAUTH_ISSUER', 'JIRA_OAUTH_AUDIENCE', 'JIRA_OAUTH_ROLE', 'JIRA_OAUTH_KEY_ID', 'JIRA_OAUTH_PRIVATE_KEY'] as const
  for (const key of required) if (!env[key]?.trim()) return key
  const keys: [IssuerKey, ...IssuerKey[]] = [{ kid: env.JIRA_OAUTH_KEY_ID!.trim(), privateKeyPem: env.JIRA_OAUTH_PRIVATE_KEY! }]
  const prevKid = env.JIRA_OAUTH_PREVIOUS_KEY_ID?.trim()
  const prevPem = env.JIRA_OAUTH_PREVIOUS_PRIVATE_KEY
  if (!!prevKid !== !!prevPem?.trim()) return 'JIRA_OAUTH_PREVIOUS_KEY_ID and JIRA_OAUTH_PREVIOUS_PRIVATE_KEY together'
  if (prevKid && prevPem) keys.push({ kid: prevKid, privateKeyPem: prevPem })

  const role = env.JIRA_OAUTH_ROLE!.trim()
  const id = JSON.stringify([env.JIRA_OAUTH_ISSUER, env.JIRA_OAUTH_AUDIENCE, role, keys])
  if (cached?.id === id) return cached.value
  try {
    const value = { issuer: createOAuthIssuer({ issuer: env.JIRA_OAUTH_ISSUER!.trim(), audience: env.JIRA_OAUTH_AUDIENCE!.trim(), keys }), role }
    cached = { id, value }
    return value
  } catch (err) {
    return (err as Error).message
  }
}

export function resetIssuerForTest(): void {
  cached = null
}
