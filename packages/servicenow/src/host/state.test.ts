import { afterEach, describe, expect, it, vi } from 'vitest'
import { getEdgeInfo, isUserMode, loadEdgeInfo, resetEdgeInfo, setEdgeInfo } from './state.js'

afterEach(() => resetEdgeInfo())

describe('edge info', () => {
  it('defaults to external-oauth with per-user history', () => {
    expect(getEdgeInfo()).toEqual({ mode: 'external-oauth', perUserHistory: true })
  })
  it('accepts known modes and falls back on junk', () => {
    setEdgeInfo({ mode: 'pat', perUserHistory: false })
    expect(getEdgeInfo()).toEqual({ mode: 'pat', perUserHistory: false })
    setEdgeInfo({ mode: 'bogus', perUserHistory: 'yes' })
    expect(getEdgeInfo()).toEqual({ mode: 'external-oauth', perUserHistory: false })
    setEdgeInfo(null)
    expect(getEdgeInfo().mode).toBe('external-oauth')
  })
  it('loads /session/info from the edge', async () => {
    const f = vi.fn(async () => Response.json({ mode: 'snowflake-oauth', perUserHistory: true }))
    await loadEdgeInfo(f as unknown as typeof fetch)
    expect(f).toHaveBeenCalledWith('/session/info', { credentials: 'omit' })
    expect(getEdgeInfo().mode).toBe('snowflake-oauth')
    await expect(loadEdgeInfo((async () => new Response('x', { status: 500 })) as unknown as typeof fetch)).rejects.toThrow('500')
  })
  it('isUserMode is true for the two per-user modes only', () => {
    expect(['external-oauth', 'snowflake-oauth', 'pat', 'keypair-service', 'local-pat'].map((m) => isUserMode(m as never)))
      .toEqual([true, true, false, false, false])
  })
})
