// @vitest-environment node
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createNodeEdge } from './app'

afterEach(() => vi.unstubAllGlobals())

describe('createNodeEdge', () => {
  it('serves /healthz and the SPA shell with Tableau CSP', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tableau-edge-'))
    await writeFile(join(dir, 'index.html'), '<html>ok</html>')
    const edge = await createNodeEdge({
      publicOrigin: 'https://edge.example',
      distRoot: dir,
      trustedProxyHops: 0,
      env: { SPCS_BASE: 'https://spcs.example', SPCS_PAT: 'pat' },
    })
    const health = await edge.handle(new Request('https://edge.example/healthz'), null)
    expect(await health.text()).toBe('ok')
    const page = await edge.handle(new Request('https://edge.example/'), null)
    expect(page.status).toBe(200)
    expect(page.headers.get('Content-Security-Policy')).toContain('frame-ancestors')
  })

  it('keeps the OAuth relay Location and bind cookie, and the /api/config CORS headers', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tableau-edge-'))
    await writeFile(join(dir, 'index.html'), '<html>ok</html>')
    const upstreamFetch = async (r: Request) => {
      if (new URL(r.url).pathname === '/oauth/start') {
        const headers = new Headers({ Location: 'https://acct.snowflakecomputing.com/oauth/authorize' })
        headers.append('Set-Cookie', 'agents_oauth_bind=b1; Path=/oauth; HttpOnly; Secure')
        headers.append('Set-Cookie', 'other=x')
        return new Response(null, { status: 302, headers })
      }
      return Response.json({ ok: true }, { headers: { 'x-internal': 'leak' } })
    }
    const edge = await createNodeEdge({
      publicOrigin: 'https://edge.example',
      distRoot: dir,
      trustedProxyHops: 0,
      env: { SPCS_BASE: 'https://spcs.example', SPCS_PAT: 'pat', ALLOWED_ORIGIN: 'https://site.online.tableau.com' },
      upstreamFetch,
    })
    const start = await edge.handle(new Request('https://edge.example/oauth/start?ticket=t'), null)
    expect(start.status).toBe(302)
    expect(start.headers.get('Location')).toBe('https://acct.snowflakecomputing.com/oauth/authorize')
    expect(start.headers.getSetCookie()).toEqual(['agents_oauth_bind=b1; Path=/oauth; HttpOnly; Secure'])

    const config = await edge.handle(new Request('https://edge.example/api/config', { headers: { Origin: 'https://site.online.tableau.com' } }), null)
    expect(config.headers.get('Access-Control-Allow-Origin')).toBe('https://site.online.tableau.com')
    expect(config.headers.get('Vary')).toContain('Origin')
    expect(config.headers.get('x-internal')).toBeNull()
  })

  it('closes the connection on a 413 so the unread body cannot poison a reused socket', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tableau-edge-'))
    await writeFile(join(dir, 'index.html'), '<html>ok</html>')
    const edge = await createNodeEdge({
      publicOrigin: 'https://edge.example',
      distRoot: dir,
      trustedProxyHops: 0,
      env: { SPCS_BASE: 'https://spcs.example', SPCS_PAT: 'pat', ALLOWED_ORIGIN: 'https://site.online.tableau.com' },
      upstreamFetch: async () => Response.json({ ok: true }),
    })
    const res = await edge.handle(new Request('https://edge.example/oauth/poll', {
      method: 'POST',
      headers: { Origin: 'https://site.online.tableau.com', 'content-type': 'application/json', 'content-length': '4097' },
      body: 'x'.repeat(4097),
    }), null)
    expect(res.status).toBe(413)
    expect(res.headers.get('connection')).toBe('close')
  })
})
