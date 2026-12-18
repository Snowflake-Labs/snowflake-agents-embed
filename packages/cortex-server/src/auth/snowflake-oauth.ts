// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { buildClientAssertionJwt } from '../crypto/client-assertion.js'

/** A Snowflake OAuth security integration's client. Exactly one of secret or key authenticates it. */
export interface SnowflakeOAuthClient {
  clientId: string
  clientSecret?: string
  privateKeyPem?: string
}

export interface SnowflakeOAuthTokens {
  access_token: string
  refresh_token?: string
  expires_in: number
}

export function oauthHost(account: string): string {
  return account.replace(/_/g, '-').toLowerCase()
}

export function tokenEndpoint(account: string): string {
  return `https://${oauthHost(account)}.snowflakecomputing.com/oauth/token-request`
}

export function authorizeEndpoint(account: string): string {
  return `https://${oauthHost(account)}.snowflakecomputing.com/oauth/authorize`
}

export function snowflakeScope(oauth: { role?: string }): string {
  return `refresh_token ${oauth.role ? `session:role:${oauth.role}` : 'session:role-any'}`
}

/**
 * POSTs a grant (authorization_code or refresh_token) to the account's token endpoint,
 * authenticating with Basic client_secret or a private_key_jwt assertion. Null on any failure;
 * the log line carries only the status and Snowflake's error code/description, never a token.
 */
export async function requestSnowflakeToken(
  account: string,
  client: SnowflakeOAuthClient,
  body: URLSearchParams,
): Promise<SnowflakeOAuthTokens | null> {
  const endpoint = tokenEndpoint(account)
  const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded' }
  if (client.clientSecret) {
    headers.Authorization = `Basic ${Buffer.from(`${client.clientId}:${client.clientSecret}`).toString('base64')}`
  } else if (client.privateKeyPem) {
    body.set('client_id', client.clientId)
    body.set('client_assertion_type', 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer')
    body.set('client_assertion', await buildClientAssertionJwt(client.clientId, client.privateKeyPem, endpoint))
  } else {
    return null
  }
  const res = await fetch(endpoint, { method: 'POST', headers, body })
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: unknown; error_description?: unknown; message?: unknown }
    console.error(`oauth token-request failed: ${JSON.stringify(endpoint)} grant=${body.get('grant_type')} ${res.status} ${String(err.error ?? '').slice(0, 80)} ${String(err.error_description ?? err.message ?? '').slice(0, 200)}`)
    return null
  }
  const json = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number }
  if (!json.access_token) return null
  return { access_token: json.access_token, refresh_token: json.refresh_token, expires_in: json.expires_in ?? 600 }
}
