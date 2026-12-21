import { describe, expect, it } from 'vitest'
import { canonicalizePath, isApiPath, isDeniedTokenApiPath } from './path'

describe('canonicalizePath', () => {
  it('decodes, lowercases, collapses slashes and strips a trailing slash', () => {
    expect(canonicalizePath('/api/token/exch%61nge')).toBe('/api/token/exchange')
    expect(canonicalizePath('/API/TOKEN/EXCHANGE/')).toBe('/api/token/exchange')
    expect(canonicalizePath('/api//token/exchange')).toBe('/api/token/exchange')
    expect(canonicalizePath('/api/%74oken/%65xchange')).toBe('/api/token/exchange')
    expect(canonicalizePath('/')).toBe('/')
  })

  it('returns null on an invalid percent-encoding', () => {
    expect(canonicalizePath('/api/token/exch%zz')).toBeNull()
  })
})

describe('isApiPath', () => {
  it('matches /api only as a whole path segment', () => {
    expect(isApiPath('/api')).toBe(true)
    expect(isApiPath('/api/x')).toBe(true)
    expect(isApiPath('/apix')).toBe(false)
    expect(isApiPath('/x/api')).toBe(false)
  })
})

describe('isDeniedTokenApiPath', () => {
  it.each(['/api/token', '/api/token/exchange', '/api/token/x'])('denies %s', (p) => {
    expect(isDeniedTokenApiPath(p)).toBe(true)
  })

  it.each(['/api/config', '/token/exchange', '/api/tokens', '/oauth/start'])('allows %s', (p) => {
    expect(isDeniedTokenApiPath(p)).toBe(false)
  })
})
