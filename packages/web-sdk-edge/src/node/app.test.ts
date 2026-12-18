// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
import { mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { baseEnv, PARENT } from '../test-helpers'
import { createNodeEdge, type NodeEdge } from './app'

let edge: NodeEdge
const get = (path: string, init?: RequestInit) => edge.handle(new Request(`https://edge.example${path}`, init), null)

beforeAll(async () => {
  const outside = await mkdtemp(join(tmpdir(), 'websdk-outside-'))
  await writeFile(join(outside, 'secret.txt'), 'secret')
  const dir = await mkdtemp(join(tmpdir(), 'websdk-edge-'))
  await mkdir(join(dir, 'embed/assets'), { recursive: true })
  await writeFile(join(dir, 'embed/index.html'), '<html>shell</html>')
  await writeFile(join(dir, 'embed/assets/app.js'), 'app()')
  await writeFile(join(dir, 'sdk.js'), 'umd()')
  await writeFile(join(dir, 'index.html'), 'root')
  await symlink(join(outside, 'secret.txt'), join(dir, 'embed/leak.txt'))
  edge = await createNodeEdge({
    publicOrigin: 'https://edge.example',
    staticDir: dir,
    trustedProxyHops: 0,
    env: { ...baseEnv, WEB_SDK_AUTH_MODE: 'pat', WEB_SDK_SHARED_SECRET: 'x'.repeat(40) },
    upstreamFetch: async () => Response.json({ ok: true }),
  })
})

describe('node edge', () => {
  it('serves the embed shell framed by the parent, and the SDK cross-origin', async () => {
    const shell = await get('/embed/?po=x')
    expect(await shell.text()).toBe('<html>shell</html>')
    expect(shell.headers.get('content-type')).toContain('text/html')
    expect(shell.headers.get('Content-Security-Policy')).toContain(`frame-ancestors ${PARENT}`)
    expect(await (await get('/embed/some/route')).text()).toBe('<html>shell</html>')
    const app = await get('/embed/assets/app.js')
    expect(app.headers.get('Cache-Control')).toContain('immutable')
    const sdk = await get('/sdk.js')
    expect(sdk.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(sdk.headers.get('content-type')).toContain('javascript')
  })
  it('serves nothing else: root, other files, symlinks out of the root, unknown /session', async () => {
    for (const p of ['/', '/index.html', '/embed/leak.txt', '/embed/%2e%2e/index.html']) expect((await get(p)).status, p).toBe(404)
    expect((await get('/session/other', { method: 'POST' })).status).toBe(404)
    expect((await get('/healthz')).status).toBe(200)
  })
})
