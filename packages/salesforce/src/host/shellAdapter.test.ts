import { describe, it, expect } from 'vitest'
import { perUserHistoryFor } from './shellAdapter.js'

describe('perUserHistoryFor', () => {
  it('is per-user only for external-oauth', () => {
    expect(perUserHistoryFor(undefined)).toBe(true)
    expect(perUserHistoryFor('external-oauth')).toBe(true)
    for (const m of ['pat', 'keypair-service', 'local-pat']) expect(perUserHistoryFor(m)).toBe(false)
  })
})
