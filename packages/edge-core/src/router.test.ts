// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { createRoute } from './router'
import type { EdgeRuntime } from './runtime'

const rt: EdgeRuntime = { upstreamFetch: vi.fn(), clientIp: () => null, requireBotVerify: false }

describe('createRoute', () => {
  const handleApi = vi.fn(async () => new Response('api', { status: 200 }))
  const post = vi.fn(async () => new Response('post', { status: 201 }))
  const route = createRoute({
    handleApi,
    postRoutes: { '/token/exchange': post },
    extraApiPrefixes: ['/oauth'],
  })

  it('sends /api and /oauth to handleApi', async () => {
    expect((await route(new Request('https://x.test/api/config'), {}, rt))?.status).toBe(200)
    expect((await route(new Request('https://x.test/oauth/start'), {}, rt))?.status).toBe(200)
  })

  it('leaves unknown paths to static assets', () => {
    expect(route(new Request('https://x.test/'), {}, rt)).toBeNull()
  })

  it('rejects non-POST on a POST route with 405', async () => {
    const res = await route(new Request('https://x.test/token/exchange'), {}, rt)
    expect(res?.status).toBe(405)
    expect(res?.headers.get('Allow')).toBe('POST')
  })

  it('runs the POST handler', async () => {
    const res = await route(new Request('https://x.test/token/exchange', { method: 'POST' }), {}, rt)
    expect(res?.status).toBe(201)
  })

  it('404s a denied /api/token path', async () => {
    const res = await route(new Request('https://x.test/api/token/exchange', { method: 'POST' }), {}, rt)
    expect(res?.status).toBe(404)
  })

  it('400s an invalid percent-encoding', async () => {
    const res = await route(new Request('https://x.test/api/token/exch%zz'), {}, rt)
    expect(res?.status).toBe(400)
  })
})
