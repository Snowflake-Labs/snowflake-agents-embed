// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect } from 'vitest'
import { remoteJwks } from './jwks.js'

describe('remoteJwks', () => {
  it('returns one key set per URL', () => {
    const a = remoteJwks('https://login.example.com/t1/keys')
    expect(remoteJwks(new URL('https://login.example.com/t1/keys'))).toBe(a)
    expect(remoteJwks('https://login.example.com/t2/keys')).not.toBe(a)
  })
})
