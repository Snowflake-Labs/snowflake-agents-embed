import { test, expect } from '@playwright/test'
import { e2eAuthMode, loadRepoEnv } from '../load-env.js'
import { allowedOrigin, edgeApi } from '../helpers/edgeProbe.js'

loadRepoEnv()

const mode = e2eAuthMode()
const tag = mode ? `@auth-${mode}` : '@auth'

// API-only: talks to the deployed edge (SIGMA_EDGE_URL), no Sigma session needed.
test.describe('edge security', { tag }, () => {
  test.skip(!mode, 'E2E_AUTH_MODE is unset')
  test.skip(!process.env.SIGMA_EDGE_URL?.trim(), 'SIGMA_EDGE_URL is unset')

  test('X1 foreign Origin is 403; allowed origin is echoed', async () => {
    const api = await edgeApi()
    for (const path of ['/api/config', '/api/agents']) {
      const foreign = await api.get(path, { headers: { Origin: 'https://evil.example' } })
      expect(foreign.status(), path).toBe(403)
    }
    const origin = allowedOrigin()
    const ok = await api.get('/api/config', { headers: { Origin: origin } })
    expect(ok.headers()['access-control-allow-origin']).toBe(origin)
    await api.dispose()
  })

  test('X2 /api/token is 404 after canonicalization', async () => {
    const api = await edgeApi()
    const origin = allowedOrigin()
    for (const path of ['/api/token', '/api/token/x', '/api/token/exch%61nge', '/API/TOKEN/X/', '/api/%74oken']) {
      const res = await api.post(path, {
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        data: {},
      })
      expect([404, 400], path).toContain(res.status())
    }
    await api.dispose()
  })

  test('X3 oversize Content-Length is 413', async () => {
    const origin = allowedOrigin()
    const api = await edgeApi()
    const over = async (path: string, bytes: number) => {
      const res = await api.post(path, {
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        data: 'x'.repeat(bytes),
      })
      return res.status()
    }
    expect(await over('/api/config', 1_000_001)).toBe(413)
    expect(await over('/oauth/poll', 4097)).toBe(413)
    await api.dispose()
  })

  test('X4 / has Sigma frame-ancestors, no localhost, and HSTS', async () => {
    const api = await edgeApi()
    const res = await api.get('/')
    const csp = res.headers()['content-security-policy'] ?? ''
    expect(csp).toMatch(/frame-ancestors/)
    expect(csp).toMatch(/sigmacomputing\.com/)
    expect(csp).not.toMatch(/localhost/)
    expect(res.headers()['strict-transport-security'] ?? '').toMatch(/max-age=/)
    await api.dispose()
  })

  test('X5 unauthenticated /api/agents is 401 or 403; /healthz is 200', async () => {
    const api = await edgeApi()
    const agents = await api.get('/api/agents')
    expect([401, 403]).toContain(agents.status())
    const health = await api.get('/healthz')
    expect(health.status()).toBe(200)
    expect(await health.text()).toBe('ok')
    await api.dispose()
  })
})
