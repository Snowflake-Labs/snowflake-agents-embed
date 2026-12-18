import { afterEach, describe, expect, it, vi } from 'vitest'
import { setHostAdapter } from '@snowflake-agents-embed/chat-core/host/hostAdapter'
import { tableauHostAdapter } from '../host/hostAdapter.js'
import { getCachedCeiling, loadAdminCeilingBeforeRender, refreshAdminCeiling } from './adminCeiling.js'

setHostAdapter(tableauHostAdapter)
afterEach(() => vi.unstubAllGlobals())

describe('loadAdminCeilingBeforeRender', () => {
  it('resolves with the server ceiling before render', async () => {
    vi.stubGlobal('window', { location: { href: 'https://x.test/index.html' } })
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ allowWriteback: true, writebackKinds: ['applyFilter'] }) })))
    const c = await loadAdminCeilingBeforeRender()
    expect(c.allowWriteback).toBe(true)
    expect(getCachedCeiling().writebackKinds).toEqual(['applyFilter'])
  })

  it('gives up after the timeout and keeps the cached ceiling', async () => {
    vi.stubGlobal('window', { location: { href: 'https://x.test/index.html' } })
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
    const t0 = Date.now()
    await loadAdminCeilingBeforeRender(50)
    expect(Date.now() - t0).toBeLessThan(1000)
  })

  it('sends the edge session so oauth-mode /api/config is not 401 (ceiling would stay deny-all)', async () => {
    vi.stubGlobal('window', { location: { href: 'https://x.test/index.html' } })
    const f = vi.fn(async () => ({ ok: true, json: async () => ({ allowWriteback: true, writebackKinds: ['applyFilter'] }) }))
    vi.stubGlobal('fetch', f)
    await refreshAdminCeiling('session-123')
    const init = (f.mock.calls[0] as unknown as [string, { headers: Record<string, string> }])[1]
    expect(init.headers['X-Edge-Session']).toBe('session-123')
  })
})
