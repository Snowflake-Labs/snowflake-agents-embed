// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { clientIpFrom, createNodeEdgeApp, loadBaseNodeConfig, rebuildRequest, type NodeRoute } from './node-app'

const ORIGIN = 'https://edge.example.com'
let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'edge-core-node-'))
  mkdirSync(join(dir, 'assets'))
  writeFileSync(join(dir, 'index.html'), '<html></html>')
  writeFileSync(join(dir, 'assets', 'app-abc.js'), 'x')
  writeFileSync(join(dir, 'font.woff2'), 'f')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function app(route: NodeRoute<object> = () => null, extra: Partial<Parameters<typeof createNodeEdgeApp>[0]> = {}) {
  return createNodeEdgeApp({
    route,
    env: {},
    publicOrigin: ORIGIN,
    staticDir: dir,
    trustedProxyHops: 0,
    requireBotVerify: true,
    securityHeaders: () => ({ 'Content-Security-Policy': "object-src 'none'", Vary: 'User-Agent' }),
    reservedPrefixes: ['/oauth'],
    missingBuildMessage: 'Build missing',
    ...extra,
  })
}

describe('createNodeEdgeApp', () => {
  it('serves /healthz without routing', async () => {
    const edge = await app(() => { throw new Error('routed') })
    const res = await edge.handle(new Request('http://x/healthz'), null)
    expect(await res.text()).toBe('ok')
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  it('gives the route the rebuilt request, client IP and bot-verify flag', async () => {
    let seen: { url: string; host: string | null; ip: string | null; verify: boolean } | undefined
    const edge = await app(async (req, _env, rt) => {
      seen = { url: req.url, host: req.headers.get('host'), ip: rt.clientIp(req), verify: rt.requireBotVerify }
      return new Response('r')
    }, { trustedProxyHops: 1 })
    await edge.handle(new Request('http://internal:8080/api/x?q=1', { headers: { 'x-forwarded-for': '1.1.1.1, 2.2.2.2' } }), '9.9.9.9')
    expect(seen).toEqual({ url: `${ORIGIN}/api/x?q=1`, host: null, ip: '2.2.2.2', verify: true })
  })

  it('keeps headers the route set, drops hop-by-hop ones, and adds no page headers by default', async () => {
    const edge = await app(async () =>
      new Response('r', { status: 405, headers: { Allow: 'POST', 'Proxy-Authenticate': 'Basic', 'Content-Encoding': 'gzip' } }))
    const res = await edge.handle(new Request('http://x/token/exchange'), null)
    expect(res.headers.get('allow')).toBe('POST')
    expect(res.headers.get('proxy-authenticate')).toBeNull()
    expect(res.headers.get('content-encoding')).toBeNull()
    expect(res.headers.get('content-security-policy')).toBeNull()
  })

  it('adds page headers to routed responses when asked, appending Vary', async () => {
    const edge = await app(async () => new Response('r', { headers: { Vary: 'Origin' } }), { secureRoutedResponses: true })
    const res = await edge.handle(new Request('http://x/api/config'), null)
    expect(res.headers.get('content-security-policy')).toBe("object-src 'none'")
    expect(res.headers.get('vary')).toBe('Origin, User-Agent')
  })

  it('closes the connection on a 413', async () => {
    const edge = await app(async () => new Response('big', { status: 413 }))
    expect((await edge.handle(new Request('http://x/api/x', { method: 'POST', body: 'x' }), null)).headers.get('connection')).toBe('close')
  })

  it('404s unrouted api and reserved paths instead of serving the shell', async () => {
    const edge = await app()
    for (const p of ['/api/nope', '/oauth/nope']) {
      const res = await edge.handle(new Request(`http://x${p}`), null)
      expect(res.status).toBe(404)
      expect(await res.json()).toEqual({ error: 'Not found' })
    }
  })

  it('405s a non-GET static request', async () => {
    const res = await (await app()).handle(new Request('http://x/', { method: 'POST', body: 'x' }), null)
    expect(res.status).toBe(405)
    expect(res.headers.get('allow')).toBe('GET, HEAD')
  })

  it('caches fingerprinted assets forever and everything else no-cache, with page headers', async () => {
    const edge = await app()
    const asset = await edge.handle(new Request('http://x/assets/app-abc.js'), null)
    expect(asset.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(asset.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
    expect(asset.headers.get('content-security-policy')).toBe("object-src 'none'")
    const font = await edge.handle(new Request('http://x/font.woff2'), null)
    expect(font.headers.get('cache-control')).toBe('no-cache')
    expect(font.headers.get('content-type')).toBe('font/woff2')
    const shell = await edge.handle(new Request('http://x/some/route'), null)
    expect(await shell.text()).toBe('<html></html>')
    expect(shell.headers.get('cache-control')).toBe('no-cache')
  })

  it('refuses traversal and serves the shell instead', async () => {
    const res = await (await app()).handle(new Request('http://x/%2e%2e%2f%2e%2e%2fetc%2fpasswd'), null)
    expect(await res.text()).toBe('<html></html>')
  })

  it('returns the missing-build message when index.html is absent', async () => {
    rmSync(join(dir, 'index.html'))
    const res = await (await app()).handle(new Request('http://x/'), null)
    expect(res.status).toBe(500)
    expect(await res.text()).toBe('Build missing')
  })
})

describe('clientIpFrom / rebuildRequest', () => {
  it('trusts X-Forwarded-For only for the configured hops', () => {
    expect(clientIpFrom('1.1.1.1, 2.2.2.2', 0, '9.9.9.9')).toBe('9.9.9.9')
    expect(clientIpFrom('1.1.1.1, 2.2.2.2', 2, '9.9.9.9')).toBe('1.1.1.1')
    expect(clientIpFrom('2.2.2.2', 2, '9.9.9.9')).toBe('9.9.9.9')
  })

  it('drops spoofable forwarding headers', () => {
    const r = rebuildRequest(new Request('http://a/x', { headers: { 'x-forwarded-host': 'evil', forwarded: 'for=1', accept: 'a' } }), ORIGIN)
    expect(r.url).toBe(`${ORIGIN}/x`)
    expect(r.headers.get('x-forwarded-host')).toBeNull()
    expect(r.headers.get('forwarded')).toBeNull()
    expect(r.headers.get('accept')).toBe('a')
  })
})

describe('loadBaseNodeConfig', () => {
  it('names PUBLIC_ORIGIN first, then the host keys in order', () => {
    expect(() => loadBaseNodeConfig({}, ['A', 'B'])).toThrow('Missing required environment: PUBLIC_ORIGIN, A, B')
  })

  it.each([
    ['http://edge.example.com', 'PUBLIC_ORIGIN must be https (http is allowed only for localhost)'],
    ['https://edge.example.com/path', 'PUBLIC_ORIGIN must be an origin only, with no path, query or credentials'],
    ['not a url', 'PUBLIC_ORIGIN must be an absolute URL'],
  ])('rejects %s', (value, message) => {
    expect(() => loadBaseNodeConfig({ PUBLIC_ORIGIN: value })).toThrow(message)
  })

  it('validates hops and port and applies defaults', () => {
    expect(() => loadBaseNodeConfig({ PUBLIC_ORIGIN: ORIGIN, TRUSTED_PROXY_HOPS: '11' })).toThrow('TRUSTED_PROXY_HOPS must be an integer from 0 to 10')
    expect(() => loadBaseNodeConfig({ PUBLIC_ORIGIN: ORIGIN, PORT: '0' })).toThrow('PORT must be 1-65535')
    expect(loadBaseNodeConfig({ PUBLIC_ORIGIN: 'http://localhost:8787' })).toEqual({
      publicOrigin: 'http://localhost:8787', port: 8080, host: '0.0.0.0', trustedProxyHops: 0,
    })
  })
})
