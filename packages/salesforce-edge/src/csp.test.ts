// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { salesforceCsp } from './csp'

describe('salesforceCsp', () => {
  it('denies framing', () => {
    expect(salesforceCsp()['Content-Security-Policy']).toContain("frame-ancestors 'none'")
  })
})
