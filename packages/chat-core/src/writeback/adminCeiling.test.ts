import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_CEILING,
  getCachedCeiling,
  parseAdminCeiling,
  readStoredCeiling,
  refreshAdminCeiling,
  resetCachedCeiling,
  setCachedCeiling,
} from './adminCeiling.js'
import { getHostAdapterOrNull, setHostAdapter, type HostAdapter } from '../host/hostAdapter.js'

const fakeAdapter: HostAdapter = {
  baseUrl: () => '',
  headers: (token, extra) => ({ 'X-User-Access-Token': token ?? '', ...extra }),
}
const initialAdapter = getHostAdapterOrNull()

afterEach(() => {
  resetCachedCeiling()
  sessionStorage.clear()
  vi.unstubAllGlobals()
  if (initialAdapter) setHostAdapter(initialAdapter)
})

describe('parseAdminCeiling', () => {
  it('requires allowWriteback to be exactly true', () => {
    expect(parseAdminCeiling({ allowWriteback: 'true' }).allowWriteback).toBe(false)
    expect(parseAdminCeiling({ allowWriteback: true, writebackKinds: ['applyFilter'] })).toMatchObject({
      allowWriteback: true,
      writebackKinds: ['applyFilter'],
    })
  })

  it('drops kinds the host does not know and clamps row limits', () => {
    const c = parseAdminCeiling({ allowWriteback: true, writebackKinds: ['applyFilter', 'dropTable'], maxSummaryRows: 99999 }, ['applyFilter'])
    expect(c.writebackKinds).toEqual(['applyFilter'])
    expect(c.maxSummaryRows).toBe(10_000)
    expect(parseAdminCeiling(null)).toEqual(DEFAULT_CEILING)
  })
})

describe('ceiling cache', () => {
  it('persists through host storage and notifies nothing when unset', () => {
    expect(readStoredCeiling()).toBeNull()
    setCachedCeiling({ ...DEFAULT_CEILING, allowWriteback: true, writebackKinds: ['applyFilter'] })
    expect(readStoredCeiling()).toMatchObject({ allowWriteback: true })
    expect(getCachedCeiling().writebackKinds).toEqual(['applyFilter'])
  })

  it('fetches /api/config through the host adapter and keeps the cache on failure', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ allowWriteback: true, writebackKinds: ['clearFilter'] }) })
      .mockResolvedValueOnce({ ok: false })
    vi.stubGlobal('fetch', fetchMock)
    expect(await refreshAdminCeiling({ token: 't' })).toMatchObject({ allowWriteback: true })
    expect(fetchMock.mock.calls[0][0]).toBe('/api/config')
    expect(await refreshAdminCeiling()).toMatchObject({ allowWriteback: true })
  })

  it('with a token, remints once on a 401 so an expired credential does not leave write-back off', async () => {
    const onUnauthorized = vi.fn().mockResolvedValue('fresh')
    setHostAdapter({ ...fakeAdapter, onUnauthorized })
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('{"error":"Unauthorized"}', { status: 401 }))
      .mockResolvedValueOnce(Response.json({ allowWriteback: true }))
    vi.stubGlobal('fetch', fetchMock)
    expect(await refreshAdminCeiling({ token: 'stale' })).toMatchObject({ allowWriteback: true })
    expect(onUnauthorized).toHaveBeenCalledOnce()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('without a token, a 401 keeps the cache and never asks the host to remint', async () => {
    const onUnauthorized = vi.fn().mockResolvedValue('fresh')
    setHostAdapter({ ...fakeAdapter, onUnauthorized })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 401 })))
    expect(await refreshAdminCeiling()).toEqual(getCachedCeiling())
    expect(onUnauthorized).not.toHaveBeenCalled()
  })
})
