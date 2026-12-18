// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect } from 'vitest'
import {
  assertNotInsecureInProduction,
  isLoopbackHost,
  parseHttpsOrigins,
  parseOriginList,
  resolveBindHost,
} from './guards.js'

const g = { label: 'X_AUTH_MODE', mode: 'pat', insecure: true }

describe('assertNotInsecureInProduction', () => {
  it('refuses an insecure mode under NODE_ENV=production', () => {
    expect(() => assertNotInsecureInProduction({ ...g, env: { NODE_ENV: 'production' }, productionHint: "'oauth'" }))
      .toThrow(`X_AUTH_MODE "pat" is not allowed when NODE_ENV=production. Use 'oauth', or set ALLOW_INSECURE_AUTH_MODE=1`)
  })

  it('allows the override, a secure mode, or a non-production env', () => {
    const hint = { productionHint: "'oauth'" }
    expect(() => assertNotInsecureInProduction({ ...g, ...hint, env: { NODE_ENV: 'production', ALLOW_INSECURE_AUTH_MODE: '1' } })).not.toThrow()
    expect(() => assertNotInsecureInProduction({ ...g, ...hint, insecure: false, env: { NODE_ENV: 'production' } })).not.toThrow()
    expect(() => assertNotInsecureInProduction({ ...g, ...hint, env: {} })).not.toThrow()
  })
})

describe('resolveBindHost', () => {
  it('uses HOST, else the default', () => {
    expect(resolveBindHost({ ...g, env: { HOST: '::1' }, defaultHost: '127.0.0.1' })).toBe('::1')
    expect(resolveBindHost({ ...g, env: {}, defaultHost: '127.0.0.1' })).toBe('127.0.0.1')
  })

  it('refuses a non-loopback bind for an insecure mode unless overridden', () => {
    expect(() => resolveBindHost({ ...g, env: {}, defaultHost: '0.0.0.0' }))
      .toThrow('X_AUTH_MODE "pat" cannot bind 0.0.0.0; use 127.0.0.1 or set ALLOW_INSECURE_AUTH_MODE=1.')
    expect(resolveBindHost({ ...g, env: { ALLOW_INSECURE_AUTH_MODE: '1' }, defaultHost: '0.0.0.0' })).toBe('0.0.0.0')
    expect(resolveBindHost({ ...g, insecure: false, env: {}, defaultHost: '0.0.0.0' })).toBe('0.0.0.0')
  })
})

describe('isLoopbackHost', () => {
  it.each([['127.0.0.1', true], ['::1', true], ['localhost', true], ['0.0.0.0', false], ['10.0.0.1', false]])(
    '%s -> %s', (h, want) => expect(isLoopbackHost(h)).toBe(want),
  )
})

describe('origin lists', () => {
  it('splits and trims', () => {
    expect(parseOriginList(' a , ,b ')).toEqual(['a', 'b'])
    expect(parseOriginList(undefined)).toEqual([])
  })

  it('requires bare https origins', () => {
    expect(parseHttpsOrigins('https://a.example/, https://b.example', 'ALLOWED_ORIGIN')).toEqual(['https://a.example', 'https://b.example'])
    expect(() => parseHttpsOrigins('nope', 'ALLOWED_ORIGIN')).toThrow('ALLOWED_ORIGIN entry "nope" is not a valid URL.')
    expect(() => parseHttpsOrigins('http://a.example', 'ALLOWED_ORIGIN')).toThrow('must be a bare https origin (no path).')
    expect(() => parseHttpsOrigins('https://a.example/x', 'ALLOWED_ORIGIN')).toThrow('must be a bare https origin (no path).')
  })
})
