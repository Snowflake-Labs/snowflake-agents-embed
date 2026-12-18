// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest'
import { serveAsset, type AssetFetcher } from './assets'

const FILES: Record<string, string> = {
  '/embed/index.html': '<html>shell</html>',
  '/embed/assets/app-1a2B_x.js': 'app()',
  '/embed/favicon.svg': '<svg/>',
  '/sdk.js': 'umd()',
  '/sdk.mjs': 'esm()',
  '/secret.txt': 'not served',
}

function fetcher(files = FILES): AssetFetcher & { fetch: ReturnType<typeof vi.fn> } {
  return {
    fetch: vi.fn(async (r: Request) => {
      const body = files[new URL(r.url).pathname]
      return body === undefined ? new Response(null, { status: 404 }) : new Response(body, { headers: { 'set-cookie': 'x=1' } })
    }),
  }
}

const get = (path: string, init?: RequestInit) => new Request(`https://edge.example${path}`, init)

describe('serveAsset', () => {
  it('serves the SDK to any origin with a short cache and no cookies', async () => {
    const res = await serveAsset(get('/sdk.js'), fetcher())
    expect(await res.text()).toBe('umd()')
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(res.headers.get('Cross-Origin-Resource-Policy')).toBe('cross-origin')
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=300')
    expect(res.headers.get('set-cookie')).toBeNull()
    expect((await serveAsset(get('/sdk.mjs'), fetcher())).status).toBe(200)
    expect((await serveAsset(get('/sdk.js.map'), fetcher())).status).toBe(404)
  })

  it('serves the shell for /embed/ and client routes, without the query', async () => {
    const f = fetcher()
    const res = await serveAsset(get('/embed/?po=https%3A%2F%2Fportal.example'), f)
    expect(await res.text()).toBe('<html>shell</html>')
    expect(res.headers.get('Cache-Control')).toBe('no-cache')
    expect(new URL(f.fetch.mock.calls[0][0].url).search).toBe('')
    expect(await (await serveAsset(get('/embed/thread/42'), f)).text()).toBe('<html>shell</html>')
    expect(await (await serveAsset(get('/embed/index.html'), f)).text()).toBe('<html>shell</html>')
  })

  it('caches fingerprinted assets forever and other embed files not at all', async () => {
    const a = await serveAsset(get('/embed/assets/app-1a2B_x.js'), fetcher())
    expect(a.headers.get('Cache-Control')).toContain('immutable')
    const b = await serveAsset(get('/embed/favicon.svg'), fetcher())
    expect(b.headers.get('Cache-Control')).toBe('no-cache')
    expect((await serveAsset(get('/embed/assets/gone.js'), fetcher())).status).toBe(404)
  })

  it('redirects /embed to /embed/ keeping the query', async () => {
    const res = await serveAsset(get('/embed?po=x'), fetcher())
    expect(res.status).toBe(308)
    expect(res.headers.get('Location')).toBe('/embed/?po=x')
  })

  it('serves nothing outside the allowlist', async () => {
    const f = fetcher()
    for (const p of ['/', '/secret.txt', '/index.html', '/embedded', '/%2e%2e/secret.txt', '/embed/%2e%2e/secret.txt']) {
      expect((await serveAsset(get(p), f)).status, p).toBe(404)
    }
    expect(f.fetch.mock.calls.every(([r]) => !new URL(r.url).pathname.includes('secret'))).toBe(true)
  })

  it('refuses writes and reports a missing build', async () => {
    expect((await serveAsset(get('/sdk.js', { method: 'POST' }), fetcher())).status).toBe(405)
    const empty = fetcher({})
    expect((await serveAsset(get('/embed/'), empty)).status).toBe(500)
    expect((await serveAsset(get('/embed/x'), empty)).status).toBe(500)
    expect((await serveAsset(get('/sdk.js'), empty)).status).toBe(404)
  })
})
