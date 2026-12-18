// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect } from 'vitest'
import { safeEqual } from './safe-equal.js'

describe('safeEqual', () => {
  it('matches equal strings only', () => {
    expect(safeEqual('abc', 'abc')).toBe(true)
    expect(safeEqual('abc', 'abd')).toBe(false)
    expect(safeEqual('abc', 'abcd')).toBe(false)
  })
  it('compares a length mismatch without throwing, including multi-byte input', () => {
    expect(safeEqual('a', 'a'.repeat(4096))).toBe(false)
    expect(safeEqual('é', 'e\u0301')).toBe(false)
    expect(safeEqual('é', 'é')).toBe(true)
  })
  it('never matches a missing or empty side', () => {
    expect(safeEqual(undefined, 'a')).toBe(false)
    expect(safeEqual('a', null)).toBe(false)
    expect(safeEqual('', '')).toBe(false)
  })
})
