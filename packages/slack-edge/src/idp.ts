// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The identity provider a Slack user links to: Snowflake OAuth (a CUSTOM client, PKCE) or Entra
// v2 for External OAuth. The edge holds the client secret; the browser only carries the code.
import {
  PermanentRefreshError,
  TransientRefreshError,
  type RefreshFn,
} from '@snowflake-agents-embed/edge-core/account-link'
import { normalizeOrigin } from '@snowflake-agents-embed/edge-core/api-proxy'
import type { SlackEdgeEnv } from './env'

export type FetchFn = (input: Request | string, init?: RequestInit) => Promise<Response>

export interface TokenSet {
  accessToken: string
  expiresIn: number
  refreshToken?: string
}

interface Idp {
  authorizeUrl(params: { redirectUri: string; state: string; challenge: string }): string
  /** Exchanges an authorization code or a refresh token at the token endpoint. */
  token(fetchFn: FetchFn, grant: Record<string, string>): Promise<Response>
}

const FORM = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }

/** `org-acct_name` → `org-acct-name`: a Worker cannot resolve an underscore host (Cloudflare 1016). */
function hyphenateHost(origin: string): string {
  const u = new URL(origin)
  u.hostname = u.hostname.replace(/_/g, '-')
  return u.origin
}

function snowflakeIdp(env: SlackEdgeEnv): Idp | string {
  const origin = normalizeOrigin(env.SNOWFLAKE_ACCOUNT_URL?.trim())
  if (!origin) return 'SNOWFLAKE_ACCOUNT_URL'
  const account = hyphenateHost(origin)
  const id = env.SNOWFLAKE_OAUTH_CLIENT_ID
  const secret = env.SNOWFLAKE_OAUTH_CLIENT_SECRET
  if (!id) return 'SNOWFLAKE_OAUTH_CLIENT_ID'
  if (!secret) return 'SNOWFLAKE_OAUTH_CLIENT_SECRET'
  const scope = env.SNOWFLAKE_OAUTH_SCOPE?.trim() || 'refresh_token'
  return {
    authorizeUrl: ({ redirectUri, state, challenge }) => {
      const q = new URLSearchParams({
        client_id: id,
        response_type: 'code',
        redirect_uri: redirectUri,
        state,
        scope: scope.split(/\s+/).includes('refresh_token') ? scope : `refresh_token ${scope}`,
        code_challenge: challenge,
        code_challenge_method: 'S256',
      })
      return `${account}/oauth/authorize?${q}`
    },
    token: (fetchFn, grant) =>
      fetchFn(`${account}/oauth/token-request`, {
        method: 'POST',
        headers: { ...FORM, Authorization: `Basic ${btoa(`${id}:${secret}`)}` },
        body: new URLSearchParams(grant).toString(),
      }),
  }
}

function entraIdp(env: SlackEdgeEnv): Idp | string {
  const tenant = env.EXTERNAL_OAUTH_TENANT_ID?.trim()
  if (!tenant || !/^[A-Za-z0-9.-]+$/.test(tenant)) return 'EXTERNAL_OAUTH_TENANT_ID'
  const id = env.EXTERNAL_OAUTH_CLIENT_ID
  const secret = env.EXTERNAL_OAUTH_CLIENT_SECRET
  const baseScope = env.EXTERNAL_OAUTH_SCOPE?.trim()
  if (!id) return 'EXTERNAL_OAUTH_CLIENT_ID'
  if (!secret) return 'EXTERNAL_OAUTH_CLIENT_SECRET'
  if (!baseScope) return 'EXTERNAL_OAUTH_SCOPE'
  const scope = `${baseScope} offline_access`
  const base = `https://login.microsoftonline.com/${tenant}/oauth2/v2.0`
  return {
    authorizeUrl: ({ redirectUri, state, challenge }) => {
      const q = new URLSearchParams({
        client_id: id,
        response_type: 'code',
        response_mode: 'query',
        redirect_uri: redirectUri,
        state,
        scope,
        code_challenge: challenge,
        code_challenge_method: 'S256',
      })
      return `${base}/authorize?${q}`
    },
    token: (fetchFn, grant) =>
      fetchFn(`${base}/token`, {
        method: 'POST',
        headers: FORM,
        body: new URLSearchParams({ client_id: id, client_secret: secret, scope, ...grant }).toString(),
      }),
  }
}

/** The configured IdP, or the name of the first missing setting. */
export function idpFor(env: SlackEdgeEnv, mode: 'snowflake-oauth' | 'external-oauth'): Idp | string {
  return mode === 'external-oauth' ? entraIdp(env) : snowflakeIdp(env)
}

async function readTokens(res: Response): Promise<{ status: number; body: Record<string, unknown> }> {
  let body: Record<string, unknown> = {}
  try {
    const parsed = (await res.json()) as unknown
    if (parsed && typeof parsed === 'object') body = parsed as Record<string, unknown>
  } catch {
    /* not JSON */
  }
  return { status: res.status, body }
}

function tokenSet(body: Record<string, unknown>): TokenSet | null {
  const at = body.access_token
  if (typeof at !== 'string' || !at) return null
  const exp = Number(body.expires_in)
  const rt = body.refresh_token
  return {
    accessToken: at,
    expiresIn: Number.isFinite(exp) && exp > 0 ? exp : 600,
    refreshToken: typeof rt === 'string' && rt ? rt : undefined,
  }
}

/** Authorization-code exchange; null on any failure (the caller shows a page). */
export async function exchangeCode(
  idp: Idp,
  fetchFn: FetchFn,
  params: { code: string; redirectUri: string; verifier: string },
): Promise<TokenSet | null> {
  try {
    const res = await idp.token(fetchFn, {
      grant_type: 'authorization_code',
      code: params.code,
      redirect_uri: params.redirectUri,
      code_verifier: params.verifier,
    })
    const { status, body } = await readTokens(res)
    return status === 200 ? tokenSet(body) : null
  } catch {
    return null
  }
}

/** A refresh runs inside Slack's 3 s ack budget, so it gets half of it. */
export const REFRESH_TIMEOUT_MS = 1500

/**
 * A RefreshFn for getLinkedToken. A 400/401 or invalid_grant means the grant is gone (Permanent,
 * the link is deleted); a network error, timeout, 429 or 5xx is Transient (a webhook is forwarded
 * with X-Link-Transient, the SPA gets a 503).
 */
export function refreshWith(idp: Idp, fetchFn: FetchFn, timeoutMs = REFRESH_TIMEOUT_MS): RefreshFn {
  const timed: FetchFn = (input, init) => fetchFn(input, { ...init, signal: AbortSignal.timeout(timeoutMs) })
  return async (refreshToken) => {
    let res: Response
    try {
      res = await idp.token(timed, { grant_type: 'refresh_token', refresh_token: refreshToken })
    } catch {
      throw new TransientRefreshError('token endpoint unreachable')
    }
    const { status, body } = await readTokens(res)
    if (body.error === 'invalid_grant' || status === 400 || status === 401) {
      // The IdP's error code only (never its description, which can echo the request).
      throw new PermanentRefreshError(`token endpoint returned ${status}${typeof body.error === 'string' ? ` ${body.error.slice(0, 40)}` : ''}`)
    }
    if (status !== 200) throw new TransientRefreshError(`token endpoint returned ${status}`)
    const tokens = tokenSet(body)
    if (!tokens) throw new TransientRefreshError('token endpoint returned no access token')
    return tokens
  }
}
