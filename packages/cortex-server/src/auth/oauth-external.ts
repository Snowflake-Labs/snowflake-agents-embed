import { jwtVerify } from 'jose'
import { remoteJwks } from './jwks.js'
import type { ExternalOAuthConfig } from '../config/oauth.js'

export interface ExternalTokens {
  access_token: string
  refresh_token?: string
  expires_in: number
}

export function externalAuthorizeUrl(cfg: ExternalOAuthConfig, state: string, challenge: string): string {
  const url = new URL(cfg.authorizeUrl)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', cfg.clientId)
  url.searchParams.set('redirect_uri', cfg.redirectUri)
  url.searchParams.set('state', state)
  url.searchParams.set('code_challenge', challenge)
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('scope', cfg.scope)
  return url.toString()
}

export async function exchangeExternalToken(
  cfg: ExternalOAuthConfig,
  body: URLSearchParams,
): Promise<ExternalTokens | null> {
  body.set('client_id', cfg.clientId)
  if (cfg.clientSecret) body.set('client_secret', cfg.clientSecret)
  if (body.get('grant_type') === 'refresh_token') body.set('scope', cfg.scope)
  let res: Response
  try {
    res = await fetch(cfg.tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    })
  } catch {
    return null
  }
  if (!res.ok) return null
  const json = (await res.json()) as Partial<ExternalTokens>
  if (!json.access_token) return null
  return { access_token: json.access_token, refresh_token: json.refresh_token, expires_in: json.expires_in ?? 600 }
}

/** Verifies the IdP access token (signature, issuer, audience) and returns the Snowflake login claim. */
export async function validateExternalToken(cfg: ExternalOAuthConfig, token: string): Promise<{ upn: string }> {
  const { payload } = await jwtVerify(token, remoteJwks(cfg.jwksUrl), {
    issuer: cfg.issuers,
    audience: cfg.audience,
    algorithms: ['RS256'],
  })
  const claim = payload.upn ?? payload.preferred_username ?? payload.email
  if (typeof claim !== 'string' || !claim) throw new Error('token has no upn claim')
  return { upn: claim }
}

export function sameUser(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase()
}
