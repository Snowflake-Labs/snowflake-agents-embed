// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The only static paths this edge serves: the iframe SPA under /embed/ and the script-tag SDK at
// /sdk.js and /sdk.mjs. Everything else 404s, so no other file in the asset directory is reachable.
// The SDK is public code with no credentials, so it alone is readable from any origin.
import { isEmbedPath } from './csp'

export interface AssetFetcher {
  fetch(request: Request): Promise<Response>
}

const SDK_FILES = new Set(['/sdk.js', '/sdk.mjs', '/sdk.js.map', '/sdk.mjs.map'])
const SHELL = '/embed/index.html'

const notFound = () => Response.json({ error: 'Not found' }, { status: 404 })

function withHeaders(res: Response, extra: Record<string, string>): Response {
  const headers = new Headers(res.headers)
  headers.delete('set-cookie')
  for (const [k, v] of Object.entries(extra)) headers.set(k, v)
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}

function fetchPath(request: Request, fetcher: AssetFetcher, pathname: string): Promise<Response> {
  const url = new URL(request.url)
  url.pathname = pathname
  url.search = ''
  return fetcher.fetch(new Request(url, { method: request.method }))
}

/** The last path segment has no extension: a client-side route, answered with the SPA shell. */
function isRoute(pathname: string): boolean {
  return !/\.[a-z0-9]+$/i.test(pathname.slice(pathname.lastIndexOf('/') + 1))
}

export async function serveAsset(request: Request, fetcher: AssetFetcher): Promise<Response> {
  const url = new URL(request.url)
  // URL parsing already resolved dot segments. Anything still encoded or doubled is refused rather than
  // decoded, and the path is kept case-sensitive because Vite's fingerprinted names are mixed case.
  const pathname = url.pathname
  if (/[%\\]|\/\//.test(pathname)) return notFound()
  if (!SDK_FILES.has(pathname) && !isEmbedPath(pathname)) return notFound()
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD' } })
  }

  if (SDK_FILES.has(pathname)) {
    const res = await fetchPath(request, fetcher, pathname)
    if (!res.ok) return notFound()
    // Unversioned URL: short cache so an upgrade reaches embedders within minutes.
    return withHeaders(res, {
      'Access-Control-Allow-Origin': '*',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Cache-Control': 'public, max-age=300',
    })
  }

  // The fragment (#n=<nonce>) survives the redirect; the query is kept explicitly.
  if (pathname === '/embed') return new Response(null, { status: 308, headers: { Location: `/embed/${url.search}` } })

  const shell = () => fetchPath(request, fetcher, SHELL)
  if (pathname === '/embed/' || pathname === SHELL) return noCache(await shell())
  const res = await fetchPath(request, fetcher, pathname)
  if (res.ok) {
    return pathname.startsWith('/embed/assets/')
      ? withHeaders(res, { 'Cache-Control': 'public, max-age=31536000, immutable' })
      : noCache(res)
  }
  return isRoute(pathname) ? noCache(await shell()) : notFound()
}

function noCache(res: Response): Response {
  if (!res.ok) return Response.json({ error: 'Embed page not built' }, { status: 500 })
  return withHeaders(res, { 'Cache-Control': 'no-cache' })
}
