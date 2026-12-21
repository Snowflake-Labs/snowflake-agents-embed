// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createNodeEdge } from './app'

const VF = 'https://a--c.vf.force.com'
describe('node edge', () => {
  it('serves healthz, CORS preflight and no pages', async () => {
    const edge = await createNodeEdge({
      publicOrigin: 'https://edge.example',
      distRoot: await mkdtemp(join(tmpdir(), 'sf-edge-')),
      trustedProxyHops: 0,
      env: { SPCS_BASE: 'https://spcs.example', SPCS_PAT: 'pat', ALLOWED_ORIGIN: VF, EDGE_SESSION_SECRET: 's'.repeat(40) },
    })
    expect((await edge.handle(new Request('https://edge.example/healthz'), null)).status).toBe(200)
    const pre = await edge.handle(new Request('https://edge.example/api/agents', { method: 'OPTIONS', headers: { Origin: VF } }), null)
    expect(pre.status).toBe(204)
    expect(pre.headers.get('Access-Control-Allow-Origin')).toBe(VF)
    expect((await edge.handle(new Request('https://edge.example/session/other', { method: 'POST' }), null)).status).toBe(404)
    expect((await edge.handle(new Request('https://edge.example/'), null)).status).toBe(500)
  })
})
