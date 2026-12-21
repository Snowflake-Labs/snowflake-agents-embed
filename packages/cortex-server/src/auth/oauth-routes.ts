import type { Context, Hono } from 'hono'
import type { ExternalOAuthConfig, OAuthConfig } from '../config/oauth.js'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import {
  bindMatches,
  bindTicket,
  confirmSession,
  createTicket,
  dropSession,
  dropTicket,
  getSession,
  getTicket,
  handleKeyFor,
  hasPending,
  isHandleKey,
  pendingFull,
  stageSession,
  updateSession,
} from './oauth-broker.js'
import { exchangeExternalToken, externalAuthorizeUrl, sameUser, validateExternalToken } from './oauth-external.js'
import { challengeFromVerifier, generateVerifier } from './oauth-pkce.js'
import {
  authorizeEndpoint,
  oauthHost,
  requestSnowflakeToken,
  snowflakeScope,
  tokenEndpoint,
  type SnowflakeOAuthTokens,
} from './snowflake-oauth.js'

const SECRET = /^[A-Za-z0-9_-]{32,128}$/
const TICKET = /^[A-Za-z0-9_-]{16,64}$/
const COMPLETION_CODE = /^[A-Za-z0-9_-]{32,128}$/
const BIND_COOKIE = 'agents_oauth_bind'

export { authorizeEndpoint, oauthHost, snowflakeScope, tokenEndpoint }

/** The slice of a host config the broker reads. */
export interface OAuthRoutesConfig {
  snowflakeAccount: string
  oauth?: OAuthConfig
  externalOauth?: ExternalOAuthConfig
}

export interface OAuthRoutesOptions {
  /** Request-body field carrying the host's signed-in user (external-oauth only), e.g. 'hostUser'. */
  userField: string
  /** Human label used in error messages, e.g. 'Host user'. */
  userLabel: string
  /** Default true. Set false for hosts with no signed user identity: the user field is then optional and not matched against the Entra upn. */
  bindHostUser?: boolean
}

function exchangeToken(config: OAuthRoutesConfig, body: URLSearchParams): Promise<SnowflakeOAuthTokens | null> {
  return config.oauth ? requestSnowflakeToken(config.snowflakeAccount, config.oauth, body) : Promise.resolve(null)
}

/** The message type the completion page posts to its opener; chat-core's host/oauthPopup listens for it. */
export const OAUTH_COMPLETE_MESSAGE = 'agents-embed-oauth-complete'
export const OAUTH_COMPLETE_SCRIPT_PATH = '/oauth/complete.js'

// Served from the broker's own origin so the page CSP (script-src 'self') allows it. The code goes
// only to an opener on this page's origin: the app that opened the popup is served by the same edge
// (the bind cookie already requires /oauth/start and /oauth/callback to share it). A link opened
// from an email has no opener, so nothing is posted and the user is sent back to the app.
const COMPLETE_SCRIPT = `(function () {
  var root = document.getElementById('agents-oauth')
  var code = root && root.getAttribute('data-code')
  var opener = window.opener
  if (!code || !opener || opener === window) return
  try {
    opener.postMessage({ type: '${OAUTH_COMPLETE_MESSAGE}', code: code }, window.location.origin)
  } catch (e) {
    return
  }
  var msg = document.getElementById('agents-oauth-msg')
  if (msg) msg.textContent = 'Signed in. You can close this window.'
  window.close()
})()
`

const escapeAttr = (v: string) => v.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`)

function completionHtml(code: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>Sign-in</title></head>` +
    `<body><main id="agents-oauth" data-code="${escapeAttr(code)}"><p id="agents-oauth-msg">Return to the app that started sign-in.</p></main>` +
    `<script src="${OAUTH_COMPLETE_SCRIPT_PATH}"></script></body></html>`
}

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown>> {
  try {
    const body = await c.req.json()
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** Stages the finished sign-in and returns the page that hands its completion code to the opener. */
function completionPage(
  c: Context,
  handleKey: string,
  t: { access_token: string; refresh_token?: string; expires_in: number },
): Response {
  const code = stageSession(handleKey, {
    accessToken: t.access_token,
    refreshToken: t.refresh_token ?? '',
    accessTokenExpiresAt: Date.now() + t.expires_in * 1000,
  })
  c.header('Cache-Control', 'no-store')
  return c.html(completionHtml(code))
}

export function registerOAuthRoutes(app: Hono, config: OAuthRoutesConfig, options: OAuthRoutesOptions): void {
  // The extension holds a random secret S and sends only handle = sha256(S). The server mints the
  // ticket used as OAuth `state`; S never appears in a URL. Anyone can call /oauth/init, so knowing S
  // is not enough: a finished sign-in is only staged, and becomes usable when /oauth/poll presents S
  // plus the one-time code the callback page posted to the window that opened the popup. A victim
  // lured to an attacker's /oauth/start link completes nothing the attacker can redeem.
  app.get(OAUTH_COMPLETE_SCRIPT_PATH, (c) =>
    c.body(COMPLETE_SCRIPT, 200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' }))

  app.post('/oauth/init', async (c) => {
    if (!config.oauth && !config.externalOauth) return c.json({ error: 'OAuth is not configured' }, 400)
    const body = await readJson(c)
    const handle = body.handle
    const rawUser = body[options.userField]
    const hostUser = typeof rawUser === 'string' ? rawUser.slice(0, 256) : undefined
    if (config.externalOauth && options.bindHostUser !== false && !hostUser) return c.json({ error: `${options.userLabel} is required` }, 400)
    if (typeof handle !== 'string' || !isHandleKey(handle)) return c.json({ error: 'Missing or malformed handle' }, 400)
    if (pendingFull()) return c.json({ error: 'Too many sign-ins in progress. Try again shortly.' }, 503)
    const verifier = generateVerifier()
    const ticket = createTicket(handle, verifier, hostUser)
    if (!ticket) return c.json({ error: 'Flow already in progress' }, 409)
    return c.json({ ticket })
  })

  app.get('/oauth/start', async (c) => {
    if (!config.oauth && !config.externalOauth) return c.json({ error: 'OAuth is not configured' }, 400)
    const ticket = c.req.query('ticket') ?? ''
    if (!TICKET.test(ticket)) return c.json({ error: 'Missing or malformed ticket' }, 400)
    const pending = getTicket(ticket)
    if (!pending) return c.json({ error: 'Unknown ticket' }, 404)
    const bind = bindTicket(ticket)
    if (!bind) return c.json({ error: 'Ticket already used' }, 409)
    const challenge = await challengeFromVerifier(pending.verifier)
    setCookie(c, BIND_COOKIE, bind, { httpOnly: true, secure: true, sameSite: 'Lax', path: '/oauth', maxAge: 600 })
    if (config.externalOauth) return c.redirect(externalAuthorizeUrl(config.externalOauth, ticket, challenge), 302)
    if (!config.oauth) return c.json({ error: 'OAuth is not configured' }, 400)
    const url = new URL(authorizeEndpoint(config.snowflakeAccount))
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('client_id', config.oauth.clientId)
    url.searchParams.set('redirect_uri', config.oauth.redirectUri)
    url.searchParams.set('state', ticket)
    url.searchParams.set('code_challenge', challenge)
    url.searchParams.set('code_challenge_method', 'S256')
    url.searchParams.set('scope', snowflakeScope(config.oauth))
    return c.redirect(url.toString(), 302)
  })

  app.get('/oauth/callback', async (c) => {
    const providerError = c.req.query('error')
    const ticket = c.req.query('state') ?? ''
    if (providerError) {
      if (TICKET.test(ticket)) dropTicket(ticket)
      return c.json({ error: 'Authorization failed' }, 400)
    }
    const code = c.req.query('code')
    if (!code || !TICKET.test(ticket)) return c.json({ error: 'Bad callback' }, 400)
    const pending = getTicket(ticket)
    if (!pending) return c.json({ error: 'Unknown ticket' }, 404)
    if (!bindMatches(pending, getCookie(c, BIND_COOKIE))) {
      dropTicket(ticket)
      return c.json({ error: 'Flow was not started in this browser' }, 403)
    }
    const ext = config.externalOauth
    if (ext) {
      const ext_tokens = await exchangeExternalToken(
        ext,
        new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: ext.redirectUri,
          code_verifier: pending.verifier,
        }),
      )
      dropTicket(ticket)
      if (!ext_tokens) return c.json({ error: 'Token exchange failed' }, 502)
      let upn: string
      try {
        upn = (await validateExternalToken(ext, ext_tokens.access_token)).upn
      } catch {
        return c.json({ error: 'Token validation failed' }, 401)
      }
      if (options.bindHostUser !== false && (!pending.hostUser || !sameUser(upn, pending.hostUser))) {
        return c.json({ error: `Signed-in user does not match the ${options.userLabel}` }, 403)
      }
      deleteCookie(c, BIND_COOKIE, { path: '/oauth' })
      return completionPage(c, pending.handleKey, ext_tokens)
    }
    const oauth = config.oauth
    if (!oauth) return c.json({ error: 'OAuth is not configured' }, 400)
    const tokens = await exchangeToken(
      config,
      new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: oauth.redirectUri,
        code_verifier: pending.verifier,
      }),
    )
    if (!tokens || !tokens.refresh_token) {
      dropTicket(ticket)
      return c.json({ error: 'Token exchange failed' }, 502)
    }
    dropTicket(ticket)
    deleteCookie(c, BIND_COOKIE, { path: '/oauth' })
    return completionPage(c, pending.handleKey, tokens)
  })

  // {sid} reports a confirmed session; {sid, code} redeems a staged sign-in (once, within 120 s).
  app.post('/oauth/poll', async (c) => {
    const body = await readJson(c)
    const secret = body.sid
    if (typeof secret !== 'string' || !SECRET.test(secret)) return c.json({ error: 'Missing or malformed sid' }, 400)
    const code = body.code
    if (code !== undefined && (typeof code !== 'string' || !COMPLETION_CODE.test(code))) {
      return c.json({ error: 'Malformed code' }, 400)
    }
    const key = handleKeyFor(secret)
    let session = getSession(key)
    if (!session && code !== undefined) {
      session = confirmSession(key, code)
      if (!session) return c.json({ error: 'Unknown sid' }, 404)
    }
    // expiresIn lets the edge bound its session by the token it stands for.
    if (session) return c.json({ done: true, expiresIn: Math.max(0, Math.floor((session.accessTokenExpiresAt - Date.now()) / 1000)) })
    if (hasPending(key)) return c.json({ done: false })
    return c.json({ error: 'Unknown sid' }, 404)
  })

  app.post('/oauth/refresh', async (c) => {
    const secret = (await readJson(c)).sid
    if (typeof secret !== 'string' || !SECRET.test(secret)) return c.json({ error: 'Missing or malformed sid' }, 400)
    const key = handleKeyFor(secret)
    const session = getSession(key)
    if (!session) return c.json({ error: 'Unknown sid' }, 404)
    const tokens = config.externalOauth
      ? await exchangeExternalToken(config.externalOauth, new URLSearchParams({ grant_type: 'refresh_token', refresh_token: session.refreshToken }))
      : await exchangeToken(config, new URLSearchParams({ grant_type: 'refresh_token', refresh_token: session.refreshToken }))
    if (!tokens) {
      dropSession(key)
      return c.json({ error: 'Refresh failed' }, 401)
    }
    updateSession(key, {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token ?? session.refreshToken,
      accessTokenExpiresAt: Date.now() + tokens.expires_in * 1000,
    })
    return c.json({ ok: true })
  })
}
