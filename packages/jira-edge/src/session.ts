// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// POST /session/forge: the Custom UI calls it through Forge invokeRemote, so Forge (not the browser)
// delivers it with the FIT as the bearer and the user's Jira token in x-forge-oauth-user.
//
// external-oauth: the edge maps the user to a LOGIN_NAME (identity.ts), signs a short-lived External
// OAuth JWT for it and seals that into the session; only the edge forwards it, as X-User-Access-Token.
// Service modes: the session carries only the verified account and installation, for per-user history.
// The surface comes from the module key Forge signed into the FIT: the JSM portal module always gets a
// portal session (409 when JIRA_PORTAL_AUTH_MODE is off); only the in-Jira UI modules get a full one; any
// other module (the comment trigger, an unknown key, none) is refused. {surface:'portal'} in the body may
// only downgrade a UI module to the portal session, never upgrade.
// Either way it is bound to the FIT's installation and account, never outlives the token it carries,
// and dies when EDGE_SESSION_SECRET rotates. The browser gets the sealed handle, nothing else.
import {
  createEdgeSessionCodec,
  EDGE_SESSION_HEADER,
  EDGE_SESSION_MAX_TTL_S,
  edgeSessionTtlS,
} from '@snowflake-agents-embed/edge-core/edge-session'
import { missingSpcsConfig } from '@snowflake-agents-embed/edge-core/api-proxy'
import { readJsonCapped } from '@snowflake-agents-embed/edge-core/body-limit'
import { authMode, json, misconfigured, portalEnabled, type JiraEdgeEnv } from './env'
import { bearerOf, fitFailure, verifiedFit } from './fit-auth'
import { parseUserMap, resolveLogin, type FetchFn, type LoginFailure } from './identity'
import { jiraIssuer } from './issuer'
import { PORTAL_MODULE, UI_MODULES } from './modules'

export { EDGE_SESSION_HEADER }

const ISSUER = 'agents-embed-jira-edge'

export interface JiraSession {
  /** user: carries a Snowflake token; svc: service credential upstream. */
  m: 'user' | 'svc'
  /** The External OAuth JWT (user sessions only). */
  tok?: string
  /** Jira accountId and Forge installation, from the FIT. */
  a: string
  i: string
  /** A JSM portal customer: the server runs it as the portal identity, on threads it owns. */
  p?: true
}

const codec = createEdgeSessionCodec<JiraSession>({
  issuer: ISSUER,
  salt: ISSUER,
  info: 'edge-session/v1',
  encode: (s) => ({ m: s.m, a: s.a, i: s.i, ...(s.tok ? { t: s.tok } : {}), ...(s.p ? { p: 1 } : {}) }),
  decode: (p) => {
    if (typeof p.a !== 'string' || !p.a || typeof p.i !== 'string' || !p.i) return null
    if (p.m === 'user' && typeof p.t === 'string' && p.t) return { m: 'user', tok: p.t, a: p.a, i: p.i }
    if (p.m === 'svc') return { m: 'svc', a: p.a, i: p.i, ...(p.p === 1 ? { p: true as const } : {}) }
    return null
  },
})

export const signJiraSession = codec.sign
export const openJiraSession = codec.open

const LOGIN_FAILURE: Record<LoginFailure, [string, number]> = {
  'no-user-token': ['Jira user token missing or rejected', 401],
  'email-hidden': ['Your Jira email is hidden or not mapped to a Snowflake user', 403],
  unavailable: ['Jira is unavailable', 503],
}

export async function handleForgeSession(request: Request, env: JiraEdgeEnv, fetchFn: FetchFn = fetch): Promise<Response> {
  const spcs = missingSpcsConfig(env)
  if (spcs) return spcs
  if (!env.EDGE_SESSION_SECRET) return misconfigured('missing EDGE_SESSION_SECRET')
  const mode = authMode(env)
  if (!mode) return misconfigured('JIRA_AUTH_MODE')

  const fit = await verifiedFit(bearerOf(request), env, true)
  if (typeof fit === 'string') return fitFailure(fit)
  const { accountId, installationId, apiBaseUrl, moduleKey } = fit
  if (!accountId) return json({ error: 'No Jira user' }, 401)
  const secret = env.EDGE_SESSION_SECRET
  const portalModule = moduleKey === PORTAL_MODULE
  if (!portalModule && !(moduleKey && UI_MODULES.has(moduleKey))) {
    return json({ error: 'This Forge module cannot open a chat session' }, 403)
  }

  // The signed module decides; the body's surface can only move a UI module down to the portal identity.
  const body = (await readJsonCapped(request, 1024).catch(() => null)) as { surface?: unknown } | null
  if (portalModule || body?.surface === 'portal') {
    if (!portalEnabled(env)) return json({ error: 'The portal is not enabled' }, 409)
    const session = await signJiraSession({ m: 'svc', a: accountId, i: installationId, p: true }, secret, EDGE_SESSION_MAX_TTL_S)
    return json({ session, expiresIn: EDGE_SESSION_MAX_TTL_S }, 200)
  }

  if (mode !== 'external-oauth') {
    const session = await signJiraSession({ m: 'svc', a: accountId, i: installationId }, secret, EDGE_SESSION_MAX_TTL_S)
    return json({ session, expiresIn: EDGE_SESSION_MAX_TTL_S }, 200)
  }

  const issuer = jiraIssuer(env)
  if (typeof issuer === 'string') return misconfigured(issuer)
  const userMap = parseUserMap(env.JIRA_USER_MAP)
  if (!userMap) return misconfigured('JIRA_USER_MAP')
  const login = await resolveLogin(accountId, apiBaseUrl, request.headers.get('x-forge-oauth-user'), userMap, fetchFn)
  if (!login.ok) {
    const [error, status] = LOGIN_FAILURE[login.reason]
    return json({ error, reason: login.reason }, status)
  }
  const minted = await issuer.issuer.mint(login.login, issuer.role)
  const ttl = edgeSessionTtlS(minted.expiresInS)
  const session = await signJiraSession({ m: 'user', tok: minted.token, a: accountId, i: installationId }, secret, ttl)
  return json({ session, expiresIn: ttl }, 200)
}
