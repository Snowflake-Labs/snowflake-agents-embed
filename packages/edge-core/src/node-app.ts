// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Self-hosted edge on Node: a host's router, then its built SPA.
//
// Differences from the Worker that matter for security:
//   - the request URL is rebuilt from the public origin, so a same-origin check never trusts
//     Host or X-Forwarded-Host
//   - the caller IP comes from the socket, or from X-Forwarded-For only for the configured
//     number of trusted proxy hops
//
// Upstream responses are filtered once, in forwardToSpcs. Filtering again here would drop
// headers a handler adds on purpose (an OAuth relay's Location and bind cookie, CORS on a
// public read).

import { readFile, realpath } from 'node:fs/promises'
import { extname, join, sep } from 'node:path'
import { isApiPath } from './path'
import type { EdgeRuntime } from './runtime'

export type NodeRoute<E> = (request: Request, env: E, rt: EdgeRuntime) => Promise<Response> | null

export interface NodeEdgeAppOptions<E> {
  route: NodeRoute<E>
  env: E
  /** Browser-facing origin, e.g. https://edge.example.com. No path. */
  publicOrigin: string
  /** The built SPA. */
  staticDir: string
  /** How many reverse proxies in front of this process append to X-Forwarded-For. */
  trustedProxyHops: number
  requireBotVerify: boolean
  /** Page headers for a request (CSP and friends). */
  securityHeaders: (request: Request) => Record<string, string>
  /** Also set the security headers on routed (API) responses, not only on static ones. */
  secureRoutedResponses?: boolean
  /** Path prefixes, besides /api, that the router owns: an unmatched one 404s rather than serving the SPA. */
  reservedPrefixes?: readonly string[]
  /** Body of the 500 when index.html is missing. */
  missingBuildMessage: string
  upstreamFetch?: (request: Request) => Promise<Response>
}

export interface NodeEdge {
  handle(request: Request, socketIp: string | null): Promise<Response>
}

export const REQUEST_DROP: ReadonlySet<string> = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer',
  'transfer-encoding', 'upgrade', 'host', 'cf-connecting-ip', 'forwarded', 'x-forwarded-for',
  'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port',
])
// fetch() has already decoded the body, so the encoding and length would describe bytes we
// no longer send; the rest are hop-by-hop.
export const RESPONSE_DROP: ReadonlySet<string> = new Set([
  'content-encoding', 'content-length', 'connection', 'keep-alive', 'transfer-encoding', 'upgrade',
  'proxy-authenticate',
])

export const MIME: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
}

export function clientIpFrom(xff: string | null, hops: number, socketIp: string | null): string | null {
  if (hops > 0 && xff) {
    const parts = xff.split(',').map((p) => p.trim()).filter(Boolean)
    if (parts.length >= hops) return parts[parts.length - hops]
  }
  return socketIp
}

export function rebuildRequest(request: Request, publicOrigin: string): Request {
  const src = new URL(request.url)
  const headers = new Headers()
  for (const [k, v] of request.headers) if (!REQUEST_DROP.has(k.toLowerCase())) headers.set(k, v)
  const hasBody = request.method !== 'GET' && request.method !== 'HEAD' && request.body !== null
  const init: RequestInit & { duplex?: 'half' } = { method: request.method, headers }
  if (hasBody) {
    init.body = request.body
    init.duplex = 'half'
  }
  return new Request(publicOrigin + src.pathname + src.search, init)
}

function setAll(headers: Headers, values: Record<string, string>): void {
  for (const [k, v] of Object.entries(values)) {
    if (k.toLowerCase() === 'vary') headers.append(k, v)
    else headers.set(k, v)
  }
}

function cleanRouted(res: Response, extra: Record<string, string> | null): Response {
  const headers = new Headers(res.headers)
  for (const name of RESPONSE_DROP) headers.delete(name)
  if (extra) setAll(headers, extra)
  // A 413 leaves the request body unread, so the socket can't be reused; say so, or a keep-alive
  // client sends its next request on a socket that is about to close.
  if (res.status === 413) headers.set('connection', 'close')
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}

async function readInside(root: string, relPath: string): Promise<{ body: Buffer; ext: string } | null> {
  let decoded: string
  try { decoded = decodeURIComponent(relPath) } catch { return null }
  if (decoded.includes('\0') || decoded.includes('\\')) return null
  const candidate = join(root, decoded)
  try {
    const real = await realpath(candidate)
    if (real !== root && !real.startsWith(root + sep)) return null
    return { body: await readFile(real), ext: extname(real).toLowerCase() }
  } catch {
    return null
  }
}

function staticResponse(
  file: { body: Buffer; ext: string },
  method: string,
  immutable: boolean,
  security: Record<string, string>,
): Response {
  return new Response(method === 'HEAD' ? null : new Uint8Array(file.body), {
    headers: {
      'content-type': MIME[file.ext] ?? 'application/octet-stream',
      'content-length': String(file.body.length),
      // Vite fingerprints everything under assets/, so it never changes at a given URL.
      'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      ...security,
    },
  })
}

export async function createNodeEdgeApp<E>(opts: NodeEdgeAppOptions<E>): Promise<NodeEdge> {
  const root = await realpath(opts.staticDir)
  const ips = new WeakMap<Request, string | null>()
  const rt: EdgeRuntime = {
    upstreamFetch: opts.upstreamFetch ?? ((r: Request) => fetch(r)),
    clientIp: (r) => ips.get(r) ?? null,
    requireBotVerify: opts.requireBotVerify,
  }
  const reserved = opts.reservedPrefixes ?? []

  return {
    async handle(original, socketIp) {
      const url = new URL(original.url)
      if (url.pathname === '/healthz') return new Response('ok', { headers: { 'cache-control': 'no-store' } })

      const ip = clientIpFrom(original.headers.get('x-forwarded-for'), opts.trustedProxyHops, socketIp)
      const request = rebuildRequest(original, opts.publicOrigin)
      ips.set(request, ip)

      const routed = await opts.route(request, opts.env, rt)
      if (routed) return cleanRouted(routed, opts.secureRoutedResponses ? opts.securityHeaders(request) : null)

      // An unknown edge path must not fall through to the SPA shell.
      if (isApiPath(url.pathname) || reserved.some((p) => url.pathname.startsWith(p))) {
        return Response.json({ error: 'Not found' }, { status: 404 })
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET, HEAD' } })
      }

      const security = opts.securityHeaders(request)
      const rel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '')
      const file = await readInside(root, rel)
      if (file) return staticResponse(file, request.method, rel.startsWith('assets/'), security)
      const shell = await readInside(root, 'index.html')
      if (!shell) return new Response(opts.missingBuildMessage, { status: 500 })
      return staticResponse(shell, request.method, false, security)
    },
  }
}

export interface BaseNodeConfig {
  publicOrigin: string
  port: number
  host: string
  trustedProxyHops: number
}

type Source = Record<string, string | undefined>

/**
 * The listener settings every Node edge shares. Throws on the first problem, naming every
 * missing key (PUBLIC_ORIGIN first, then the host's required keys in order).
 */
export function loadBaseNodeConfig(src: Source, required: readonly string[] = []): BaseNodeConfig {
  const missing = required.filter((k) => !src[k])
  const raw = src.PUBLIC_ORIGIN
  if (!raw) missing.unshift('PUBLIC_ORIGIN')
  if (missing.length) throw new Error(`Missing required environment: ${missing.join(', ')}`)

  let origin: URL
  try { origin = new URL(raw as string) } catch { throw new Error('PUBLIC_ORIGIN must be an absolute URL') }
  const isLocal = origin.hostname === 'localhost' || origin.hostname === '127.0.0.1'
  if (origin.protocol !== 'https:' && !(isLocal && origin.protocol === 'http:')) {
    throw new Error('PUBLIC_ORIGIN must be https (http is allowed only for localhost)')
  }
  if (origin.pathname !== '/' || origin.search || origin.hash || origin.username) {
    throw new Error('PUBLIC_ORIGIN must be an origin only, with no path, query or credentials')
  }

  const hops = Number(src.TRUSTED_PROXY_HOPS ?? '0')
  if (!Number.isInteger(hops) || hops < 0 || hops > 10) throw new Error('TRUSTED_PROXY_HOPS must be an integer from 0 to 10')
  const port = Number(src.PORT ?? '8080')
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be 1-65535')

  return { publicOrigin: origin.origin, port, host: src.HOST || '0.0.0.0', trustedProxyHops: hops }
}
