// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest'
import { parseWritebackCeilingEnv } from './writeback.js'

const KINDS = ['a', 'b', 'c'] as const
const parse = (env: NodeJS.ProcessEnv) => parseWritebackCeilingEnv('X', KINDS, env)

describe('parseWritebackCeilingEnv', () => {
  it('is off by default and when off grants no kinds', () => {
    expect(parse({})).toEqual({ allowWriteback: false, writebackKinds: [] })
    expect(parse({ X_ALLOW_WRITEBACK: 'yes', X_WRITEBACK_KINDS: 'a' })).toEqual({ allowWriteback: false, writebackKinds: [] })
  })

  it('defaults to every kind, and narrows to known listed kinds', () => {
    expect(parse({ X_ALLOW_WRITEBACK: '1' }).writebackKinds).toEqual(['a', 'b', 'c'])
    expect(parse({ X_ALLOW_WRITEBACK: 'true', X_WRITEBACK_KINDS: ' b, zzz ,b,' }).writebackKinds).toEqual(['b'])
    expect(parse({ X_ALLOW_WRITEBACK: 'true', X_WRITEBACK_KINDS: 'zzz' }).writebackKinds).toEqual([])
  })
})
