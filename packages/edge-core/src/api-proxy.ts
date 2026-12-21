// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { filterUpstreamResponse } from './filter-headers'
import { REQUEST_ALLOW } from './strip-headers'
import { defaultRuntime, type EdgeRuntime } from './runtime'
import { capBody, payloadTooLarge } from './body-limit'
import { canonicalizePath, isDeniedTokenApiPath } from './path'

export interface SpcsProxyEnv {
  SPCS_BASE: string
  SPCS_PAT: string
  ALLOWED_ORIGIN?: string
}

/** An extra origin must be a bare https origin (no wildcard, path or credentials); anything else is ignored. */
export function normalizeOrigin(value: string | undefined): string | null {
  if (!value) return null
  try {
    const u = new URL(value)
    if (u.protocol !== 'https:' || u.username || u.password || u.hostname.includes('*')) return null
    if (u.origin !== value.replace(/\/$/, '')) return null
    return u.origin
  } catch {
    return null
  }
}

export function allowedOrigins(requestUrl: URL, env: Pick<SpcsProxyEnv, 'ALLOWED_ORIGIN'>): Set<string> {
  const allowed = new Set<string>([requestUrl.origin])
  const extra = normalizeOrigin(env.ALLOWED_ORIGIN)
  if (extra) allowed.add(extra)
  return allowed
}

export function missingSpcsConfig(env: SpcsProxyEnv): Response | null {
  if (!env.SPCS_BASE) {
    return Response.json({ error: 'Proxy misconfigured: missing SPCS_BASE' }, { status: 500 })
  }
  if (!env.SPCS_PAT) {
    return Response.json({ error: 'Proxy misconfigured: missing SPCS_PAT' }, { status: 500 })
  }
  return null
}

export interface ForwardToSpcsOptions {
  request: Request
  env: SpcsProxyEnv
  rt?: EdgeRuntime
  /** Forward to this SPCS path instead of the request's own (the query string is kept). */
  upstreamPath?: string
  userToken?: string
  extraRequestHeaders?: Record<string, string>
  body?: string
  /** Sign-in popup navigation: relay only the OAuth bind cookie and an https redirect, never follow it. */
  oauthNavigation?: boolean
  /** Sees the raw upstream response (internal headers intact) before it is filtered. Not called for a 3xx. */
  onUpstream?: (raw: Response) => void | Promise<void>
}

/** Credential headers only the edge may set. A client value is always dropped, whatever the allowlist says. */
const EDGE_ONLY_HEADERS = ['X-User-Access-Token', 'X-Agents-Session', 'X-Link-Code', 'X-Bot-Auth']

export const OAUTH_BIND_COOKIE = 'agents_oauth_bind'

function bindCookieFrom(header: string | null): string | null {
  if (!header) return null
  for (const part of header.split(';')) {
    const [name, ...rest] = part.trim().split('=')
    if (name === OAUTH_BIND_COOKIE) return `${name}=${rest.join('=')}`
  }
  return null
}

function relayOAuthNavigation(response: Response): Response {
  const out = filterUpstreamResponse(response)
  const headers = new Headers(out.headers)
  const cookies = response.headers.getSetCookie?.() ?? []
  for (const c of cookies) if (c.startsWith(`${OAUTH_BIND_COOKIE}=`)) headers.append('Set-Cookie', c)
  if (response.status >= 300 && response.status < 400) {
    const loc = response.headers.get('Location')
    let ok = false
    try { ok = !!loc && new URL(loc).protocol === 'https:' } catch { /* malformed */ }
    if (!ok) return Response.json({ error: 'Bad gateway' }, { status: 502 })
    headers.set('Location', loc as string)
  }
  return new Response(out.body, { status: out.status, statusText: out.statusText, headers })
}

/**
 * Copy allow-listed request headers, attach the SPCS PAT, optionally inject a user token,
 * and fetch the upstream. Host-specific auth (edge session, bot JWT) happens before this.
 */
export async function forwardToSpcs(opts: ForwardToSpcsOptions): Promise<Response> {
  const rt = opts.rt ?? defaultRuntime
  const url = new URL(opts.request.url)
  const upstream = `${opts.env.SPCS_BASE}${opts.upstreamPath ?? url.pathname}${url.search}`

  const headers = new Headers()
  for (const [key, value] of opts.request.headers.entries()) {
    if (REQUEST_ALLOW.has(key.toLowerCase())) {
      headers.set(key, value)
    }
  }
  for (const name of EDGE_ONLY_HEADERS) headers.delete(name)
  if (opts.body !== undefined) headers.delete('Content-Length')
  if (opts.userToken) headers.set('X-User-Access-Token', opts.userToken)
  if (opts.extraRequestHeaders) {
    for (const [key, value] of Object.entries(opts.extraRequestHeaders)) headers.set(key, value)
  }
  if (opts.oauthNavigation) {
    const bind = bindCookieFrom(opts.request.headers.get('Cookie'))
    if (bind) headers.set('Cookie', bind)
  }
  headers.set('Authorization', `Snowflake Token="${opts.env.SPCS_PAT}"`)
  const clientIp = rt.clientIp(opts.request)
  if (clientIp) headers.set('X-Agents-Client-Ip', clientIp)

  const init: RequestInit & { duplex: 'half' } = {
    method: opts.request.method,
    headers,
    body: opts.body ?? opts.request.body,
    duplex: 'half',
    redirect: 'manual',
  }
  const proxyReq = new Request(upstream, init)
  const response = await rt.upstreamFetch(proxyReq)
  if (opts.oauthNavigation) return relayOAuthNavigation(response)
  if (response.status >= 300 && response.status < 400) {
    return Response.json({ error: 'Bad gateway' }, { status: 502 })
  }
  await opts.onUpstream?.(response)
  return filterUpstreamResponse(response)
}

export interface ApiRequestContext<E> {
  request: Request
  env: E
  rt: EdgeRuntime
  url: URL
  /** Canonical path. */
  pathname: string
}

/** What an authenticator hands to the forwarder once the caller is accepted. */
export interface ApiAuthResult {
  userToken?: string
  extraHeaders?: Record<string, string>
  /** A body the authenticator already read (and so consumed) from the request. */
  body?: string
  onUpstream?: (raw: Response) => void | Promise<void>
}

export interface ApiHandlerOptions<E extends SpcsProxyEnv> {
  /** Env keys that must be non-empty, checked after SPCS_BASE and SPCS_PAT. Missing gives a 500 naming the key. */
  requiredSecrets?: readonly (keyof E & string)[]
  /** Return false to answer 403 Forbidden origin. Runs before authenticate. Omit to skip. */
  originPolicy?: (ctx: ApiRequestContext<E>) => boolean
  /** Byte cap for the forwarded body on this path, or undefined for no cap. */
  maxBodyBytes?: (ctx: ApiRequestContext<E>) => number | undefined
  /** Accepts the caller (returns what to forward) or rejects it (returns the Response). */
  authenticate: (ctx: ApiRequestContext<E>) => Promise<ApiAuthResult | Response>
  /** Sign-in popup navigation paths; see ForwardToSpcsOptions.oauthNavigation. */
  oauthNavigation?: (ctx: ApiRequestContext<E>) => boolean
  /** Adjusts the response sent to the client, e.g. CORS on a public read. */
  decorate?: (response: Response, ctx: ApiRequestContext<E>) => Response
}

/**
 * The /api handler every edge host shares: config checks, path canonicalization, the origin
 * gate, the body cap, host authentication, and the PAT-attaching forward. Nothing reaches
 * SPCS until authenticate accepts the caller.
 */
export function createApiHandler<E extends SpcsProxyEnv>(opts: ApiHandlerOptions<E>) {
  return async function handleApi(request: Request, env: E, rt: EdgeRuntime = defaultRuntime): Promise<Response> {
    const misconfigured = missingSpcsConfig(env)
    if (misconfigured) return misconfigured
    for (const key of opts.requiredSecrets ?? []) {
      if (!env[key]) return Response.json({ error: `Proxy misconfigured: missing ${key}` }, { status: 500 })
    }
    const url = new URL(request.url)
    const pathname = canonicalizePath(url.pathname)
    if (pathname === null) return Response.json({ error: 'Bad request' }, { status: 400 })
    // Belt-and-suspenders with the router: an SPCS token route would hand back a raw Snowflake token.
    if (isDeniedTokenApiPath(pathname)) return Response.json({ error: 'Not found' }, { status: 404 })

    let ctx: ApiRequestContext<E> = { request, env, rt, url, pathname }
    if (opts.originPolicy && !opts.originPolicy(ctx)) {
      return Response.json({ error: 'Forbidden origin' }, { status: 403 })
    }
    let exceeded = () => false
    const max = opts.maxBodyBytes?.(ctx)
    if (max !== undefined) {
      const capped = capBody(request, max)
      if (!capped) return payloadTooLarge()
      exceeded = capped.exceeded
      ctx = { ...ctx, request: capped.request }
    }

    const auth = await opts.authenticate(ctx)
    if (auth instanceof Response) return auth

    let response: Response
    try {
      response = await forwardToSpcs({
        request: ctx.request,
        env,
        rt,
        userToken: auth.userToken,
        extraRequestHeaders: auth.extraHeaders,
        body: auth.body,
        oauthNavigation: opts.oauthNavigation?.(ctx) ?? false,
        onUpstream: auth.onUpstream,
      })
    } catch (err) {
      if (exceeded()) return payloadTooLarge()
      throw err
    }
    if (exceeded()) {
      await response.body?.cancel().catch(() => undefined)
      return payloadTooLarge()
    }
    return opts.decorate ? opts.decorate(response, ctx) : response
  }
}
