// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest'
import { readFrameParams } from './frame.js'

const N = 'a'.repeat(32)

describe('readFrameParams', () => {
  it('prefers ancestorOrigins over the claimed po', () => {
    const loc = { search: '?po=https%3A%2F%2Fevil.example', hash: `#n=${N}`, ancestorOrigins: { length: 1, 0: 'https://portal.example' } }
    expect(readFrameParams(loc, true)).toEqual({ parentOrigin: 'https://portal.example', nonce: N })
  })

  it('falls back to po when the browser has no ancestorOrigins', () => {
    expect(readFrameParams({ search: '?po=https://portal.example', hash: `#n=${N}` }, true).parentOrigin).toBe('https://portal.example')
  })

  it('rejects a malformed origin or nonce', () => {
    expect(readFrameParams({ search: '?po=javascript:alert(1)', hash: '#n=short' }, true)).toEqual({ parentOrigin: null, nonce: null })
  })

  it('returns nulls when not framed', () => {
    expect(readFrameParams({ search: '?po=https://portal.example', hash: `#n=${N}` }, false)).toEqual({ parentOrigin: null, nonce: null })
  })
})
