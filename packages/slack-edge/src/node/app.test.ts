// @vitest-environment node
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createNodeEdge } from './app'

async function edge(withDeps = false) {
  const dir = await mkdtemp(join(tmpdir(), 'slack-edge-'))
  await writeFile(join(dir, 'index.html'), '<html>ok</html>')
  return createNodeEdge({
    publicOrigin: 'https://edge.example',
    distRoot: dir,
    trustedProxyHops: 0,
    env: { SPCS_BASE: 'https://spcs.example', SPCS_PAT: 'pat', SLACK_AUTH_MODE: 'pat', SLACK_SIGNING_SECRET: 'sig', SLACK_TEAM_ID: 'T1', SLACK_SHARED_SECRET: 'shared' },
    upstreamFetch: async () => new Response('ok'),
    ...(withDeps ? { deps: { nowS: () => 0 } } : {}),
  })
}

describe('createNodeEdge', () => {
  it('serves /healthz and the SPA shell with the no-framing CSP', async () => {
    const e = await edge()
    expect(await (await e.handle(new Request('https://edge.example/healthz'), null)).text()).toBe('ok')
    const page = await e.handle(new Request('https://edge.example/'), null)
    expect(page.status).toBe(200)
    expect(page.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'")
  })

  it('routes webhooks and /link through the Slack router, never to static files', async () => {
    const e = await edge(true)
    const hook = await e.handle(new Request('https://edge.example/api/slack/events', { method: 'POST', body: '{}' }), null)
    expect(hook.status).toBe(401)
    const link = await e.handle(new Request('https://edge.example/link/start'), null)
    expect(link.status).toBe(500)
    expect(link.headers.get('Content-Security-Policy')).toContain("default-src 'none'")
  })
})
