import { requireEnv } from './runtime.js'

export interface OAuthConfig {
  clientId: string
  privateKeyPem?: string
  clientSecret?: string
  redirectUri: string
  role?: string
}

export interface ExternalOAuthConfig {
  clientId: string
  clientSecret?: string
  redirectUri: string
  audience: string[]
  scope: string
  issuers: string[]
  authorizeUrl: string
  tokenUrl: string
  jwksUrl: string
}

export function parseOAuthRole(raw: string | undefined): string | undefined {
  const role = raw?.trim()
  if (!role) return undefined
  if (!/^[A-Za-z_][A-Za-z0-9_$]*$/.test(role)) throw new Error('OAUTH_ROLE must be an unquoted Snowflake role identifier (letters, digits, _ and $).')
  return role
}

/** Snowflake OAuth integration client from OAUTH_CLIENT_ID, OAUTH_CLIENT_SECRET or OAUTH_CLIENT_PRIVATE_KEY, OAUTH_REDIRECT_URI and OAUTH_ROLE. */
export function parseOAuthConfig(env: NodeJS.ProcessEnv): OAuthConfig {
  return {
    clientId: requireEnv(env, 'OAUTH_CLIENT_ID'),
    ...(env.OAUTH_CLIENT_SECRET
      ? { clientSecret: env.OAUTH_CLIENT_SECRET }
      : { privateKeyPem: requireEnv(env, 'OAUTH_CLIENT_PRIVATE_KEY') }),
    redirectUri: requireEnv(env, 'OAUTH_REDIRECT_URI'),
    role: parseOAuthRole(env.OAUTH_ROLE),
  }
}

export function parseExternalOAuth(env: NodeJS.ProcessEnv): ExternalOAuthConfig {
  const issuer = requireEnv(env, 'EXTERNAL_OAUTH_ISSUER').replace(/\/$/, '')
  const m = /^https:\/\/login\.microsoftonline\.com\/([0-9a-fA-F-]{36})\/v2\.0$/.exec(issuer)
  if (!m) throw new Error('EXTERNAL_OAUTH_ISSUER must be an Entra v2 issuer: https://login.microsoftonline.com/<tenant-id>/v2.0')
  const tenant = m[1]
  const clientId = requireEnv(env, 'EXTERNAL_OAUTH_CLIENT_ID')
  const audience = (env.EXTERNAL_OAUTH_AUDIENCE ?? '').split(/[\s,]+/).filter(Boolean)
  if (!audience.length) throw new Error('EXTERNAL_OAUTH_AUDIENCE is required (the Snowflake resource app id URI configured in the security integration).')
  const base = `https://login.microsoftonline.com/${tenant}`
  return {
    clientId,
    clientSecret: env.EXTERNAL_OAUTH_CLIENT_SECRET || undefined,
    redirectUri: requireEnv(env, 'OAUTH_REDIRECT_URI'),
    audience,
    scope: env.EXTERNAL_OAUTH_SCOPE || `${audience[0]}/session:role-any offline_access`,
    issuers: [issuer, `https://sts.windows.net/${tenant}/`],
    authorizeUrl: `${base}/oauth2/v2.0/authorize`,
    tokenUrl: `${base}/oauth2/v2.0/token`,
    jwksUrl: env.EXTERNAL_OAUTH_JWKS_URL || `${base}/discovery/v2.0/keys`,
  }
}
