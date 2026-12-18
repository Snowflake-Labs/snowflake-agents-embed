// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createHostAdapter } from './createHostAdapter.js'

afterEach(() => { vi.unstubAllGlobals() })

describe('createHostAdapter', () => {
  it('sends only JSON content-type until a session is set, then the configured session header', () => {
    const h = createHostAdapter({ platform: 'x', productName: 'X', sessionHeader: 'X-Edge-Session' })
    expect(h.adapter.headers('tok')).toEqual({ 'Content-Type': 'application/json' })
    h.setSession('sess')
    expect(h.adapter.headers('tok')['X-Edge-Session']).toBe('sess')
    h.setSession(null)
    expect(h.adapter.headers('tok')['X-Edge-Session']).toBeUndefined()
  })

  it('merges authHeaders and extra headers, extra winning', () => {
    const h = createHostAdapter({
      platform: 'x', productName: 'X', sessionHeader: 'S',
      authHeaders: (t) => (t ? { Authorization: `Bearer ${t}` } : {}),
    })
    expect(h.adapter.headers('tok', { Accept: 'text/event-stream' })).toEqual({
      'Content-Type': 'application/json', Authorization: 'Bearer tok', Accept: 'text/event-stream',
    })
    expect(h.adapter.headers(undefined).Authorization).toBeUndefined()
  })

  it('exposes identity fields and omits optional ones that were not configured', () => {
    const h = createHostAdapter({ platform: 'x', productName: 'X', sessionHeader: 'S' })
    expect(h.adapter.platform).toBe('x')
    expect(h.adapter.productName).toBe('X')
    expect(h.adapter.dictationBlocked).toBeUndefined()
    expect(h.adapter.renderMessageExtension).toBeUndefined()
    expect(h.adapter.baseUrl()).toBe('')
  })

  it('onUnauthorized forwards to the late-bound handler', async () => {
    const h = createHostAdapter({ platform: 'x', productName: 'X', sessionHeader: 'S' })
    expect(await h.adapter.onUnauthorized!()).toBeNull()
    h.setOnUnauthorized(async () => 'fresh')
    expect(await h.adapter.onUnauthorized!()).toBe('fresh')
    h.setOnUnauthorized(undefined)
    expect(await h.adapter.onUnauthorized!()).toBeNull()
  })

  it('openExternalUrl opens https only', () => {
    const open = vi.fn()
    vi.stubGlobal('open', open)
    const h = createHostAdapter({ platform: 'x', productName: 'X', sessionHeader: 'S' })
    h.adapter.openExternalUrl!('javascript:alert(1)')
    h.adapter.openExternalUrl!('http://example.com')
    expect(open).not.toHaveBeenCalled()
    h.adapter.openExternalUrl!('https://example.com')
    expect(open).toHaveBeenCalledWith('https://example.com', '_blank', 'noopener,noreferrer')
  })

  it('telemetry POSTs to baseUrl + /api/telemetry with the session header and swallows failures', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('', { status: 204 }))
    vi.stubGlobal('fetch', fetchMock)
    const h = createHostAdapter({ platform: 'x', productName: 'X', sessionHeader: 'S', baseUrl: () => 'https://edge' })
    h.setSession('sess')
    h.adapter.telemetry!('tok', 'agent_run', { ttftMs: 1 })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://edge/api/telemetry')
    expect(init.headers.S).toBe('sess')
    expect(JSON.parse(init.body)).toEqual({ event: 'agent_run', fields: { ttftMs: 1 } })

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('down')))
    expect(() => h.adapter.telemetry!('tok', 'e')).not.toThrow()
  })
})
