// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest'
import { denyAllVegaLoader, sanitizeChartSpec } from './chartSpec'

describe('chartSpec seam', () => {
  it('strips remote loads and signals', () => {
    const spec = sanitizeChartSpec({ data: { url: 'https://evil.example/x.csv', values: [] }, signals: [{}], mark: 'bar' })
    expect(spec).toEqual({ data: { values: [] }, mark: 'bar' })
    expect(sanitizeChartSpec([1])).toBeNull()
  })

  it('denies every loader call', async () => {
    await expect(denyAllVegaLoader.load()).rejects.toThrow('remote loads disabled')
    await expect(denyAllVegaLoader.sanitize()).rejects.toThrow('remote loads disabled')
  })
})
