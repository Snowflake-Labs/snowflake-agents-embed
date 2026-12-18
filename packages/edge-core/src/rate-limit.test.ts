// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest'
import { createEdgeRateLimiter } from './rate-limit'

describe('createEdgeRateLimiter', () => {
  it('counts per key in a fixed window without a binding', async () => {
    let t = 0
    const rl = createEdgeRateLimiter({ windowMs: 60_000, max: 2, now: () => t })()
    expect([await rl.allow('a'), await rl.allow('a'), await rl.allow('a')]).toEqual([true, true, false])
    expect(await rl.allow('b')).toBe(true)
    t = 60_000
    expect(await rl.allow('a')).toBe(true)
  })

  it('caps the tracked keys', async () => {
    let t = 0
    const rl = createEdgeRateLimiter({ windowMs: 1000, max: 1, now: () => t, maxKeys: 2 })()
    await rl.allow('a')
    await rl.allow('b')
    // Full and nothing expired: the oldest key is evicted and starts over.
    expect(await rl.allow('c')).toBe(true)
    expect(await rl.allow('a')).toBe(true)
    t = 1000
    expect(await rl.allow('d')).toBe(true)
    expect(await rl.allow('d')).toBe(false)
  })

  it('uses the binding when present and falls back if it throws', async () => {
    const keys: string[] = []
    const make = createEdgeRateLimiter({ windowMs: 60_000, max: 1, now: () => 0 })
    const ok = make({ limit: async ({ key }) => (keys.push(key), { success: key !== 'over' }) })
    expect([await ok.allow('k'), await ok.allow('k'), await ok.allow('over')]).toEqual([true, true, false])
    expect(keys).toEqual(['k', 'k', 'over'])
    const broken = make({ limit: async () => Promise.reject(new Error('binding')) })
    expect([await broken.allow('x'), await broken.allow('x')]).toEqual([true, false])
  })
})
