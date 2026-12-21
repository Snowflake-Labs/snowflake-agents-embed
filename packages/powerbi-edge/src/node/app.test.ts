import { describe, expect, it, vi } from 'vitest'
import { signPowerBiSession } from '../session'
import { createNodeEdge } from './app'

const SECRET = 'y'.repeat(40)
const env = {
  SPCS_BASE: 'https://spcs.example',
  SPCS_PAT: 'pat',
  EDGE_SESSION_SECRET: SECRET,
  AZURE_TENANT_ID: 't',
  OBO_CLIENT_ID: 'c',
  OBO_CLIENT_SECRET: 's',
  SNOWFLAKE_SCOPE: 'scope',
}

describe('node edge', () => {
  it('serves /healthz and 404s unknown paths', async () => {
    const edge = createNodeEdge({ publicOrigin: 'https://edge.example', trustedProxyHops: 0, env })
    expect((await edge.handle(new Request('http://x/healthz'), null)).status).toBe(200)
    expect((await edge.handle(new Request('http://x/other'), null)).status).toBe(404)
  })

  it('proxies /api with a valid session and passes the client IP', async () => {
    const upstreamFetch = vi.fn(async (_r: Request) => Response.json({ ok: true }))
    const edge = createNodeEdge({ publicOrigin: 'https://edge.example', trustedProxyHops: 1, env, upstreamFetch })
    const session = await signPowerBiSession({ tid: 't', oid: 'o', snowflakeToken: 'u' }, SECRET, 60)
    const res = await edge.handle(
      new Request('http://internal/api/agents', {
        headers: { 'X-Edge-Session': session, 'X-Forwarded-For': '9.9.9.9' },
      }),
      '10.0.0.1',
    )
    expect(res.status).toBe(200)
    const sent = upstreamFetch.mock.calls[0]![0]
    expect(sent.url).toBe('https://spcs.example/api/agents')
    expect(sent.headers.get('X-Agents-Client-Ip')).toBe('9.9.9.9')
  })

  it('401s /api without a session', async () => {
    const edge = createNodeEdge({ publicOrigin: 'https://edge.example', trustedProxyHops: 0, env })
    expect((await edge.handle(new Request('http://x/api/agents'), null)).status).toBe(401)
  })
})
