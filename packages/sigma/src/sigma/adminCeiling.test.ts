import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_CEILING, getCachedCeiling, resetCachedCeiling } from '@snowflake-agents-embed/chat-core/writeback'
import { loadAdminCeilingBeforeRender, refreshCeiling } from './adminCeiling'

const json = (body: unknown, ok = true) => ({ ok, json: async () => body }) as Response

beforeEach(() => resetCachedCeiling())
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('adminCeiling', () => {
  it('fetches /api/config with the token and keeps only implemented kinds', async () => {
    const f = vi.fn().mockResolvedValue(
      json({ allowWriteback: true, writebackKinds: ['setControl', 'runAction'], maxSummaryRows: 50 }),
    )
    vi.stubGlobal('fetch', f)
    const c = await refreshCeiling('tok')
    expect(String(f.mock.calls[0]![0])).toMatch(/\/api\/config$/)
    expect(JSON.stringify(f.mock.calls[0]![1])).toContain('tok')
    expect(c.writebackKinds).toEqual(['setControl'])
    expect(c.allowWriteback).toBe(true)
  })

  it('loadAdminCeilingBeforeRender returns the fetched ceiling', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ allowWriteback: true, writebackKinds: ['clearControl'] })))
    const c = await loadAdminCeilingBeforeRender()
    expect(c.writebackKinds).toEqual(['clearControl'])
  })

  it('falls back to the deny-all cached ceiling when the fetch rejects', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
    expect(await loadAdminCeilingBeforeRender()).toEqual(DEFAULT_CEILING)
    expect(getCachedCeiling().allowWriteback).toBe(false)
  })

  it('falls back to the cached ceiling after the timeout', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise(() => {})))
    const p = loadAdminCeilingBeforeRender(50)
    await vi.advanceTimersByTimeAsync(60)
    expect(await p).toEqual(DEFAULT_CEILING)
  })
})
