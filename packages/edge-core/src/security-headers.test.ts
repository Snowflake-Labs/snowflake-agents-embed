// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest'
import { buildSecurityHeaders, setSecurityHeaders, validSources } from './security-headers'

describe('buildSecurityHeaders', () => {
  it('puts frame-ancestors first and extra connect sources after self', () => {
    const h = buildSecurityHeaders({ frameAncestors: 'https://host.example', connectSrc: ['https://idp.example'] })
    expect(h['Content-Security-Policy']).toBe(
      "frame-ancestors https://host.example; default-src 'self'; script-src 'self'; connect-src 'self' https://idp.example; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; object-src 'none'; base-uri 'self'",
    )
    expect(h).not.toHaveProperty('X-Frame-Options')
    expect(h).not.toHaveProperty('Vary')
  })

  it('omits frame-ancestors when null and can vary on User-Agent', () => {
    const h = buildSecurityHeaders({ frameAncestors: null }, { varyUserAgent: true })
    expect(h['Content-Security-Policy']).not.toContain('frame-ancestors')
    expect(h['Content-Security-Policy'].startsWith("default-src 'self'; script-src 'self'")).toBe(true)
    expect(h.Vary).toBe('User-Agent')
  })

  it('blocks remote images (zero-click exfiltration from agent markdown) and sets a default-src', () => {
    const csp = buildSecurityHeaders({ frameAncestors: "'none'", connectSrc: ['https://idp.example'] })['Content-Security-Policy']
    const directives = Object.fromEntries(csp.split('; ').map((d) => [d.split(' ')[0], d.split(' ').slice(1).join(' ')]))
    expect(directives['img-src']).toBe("'self' data: blob:")
    expect(directives['default-src']).toBe("'self'")
    expect(directives['script-src']).toBe("'self'")
    expect(directives['connect-src']).toBe("'self' https://idp.example")
    expect(directives['object-src']).toBe("'none'")
    expect(directives['frame-ancestors']).toBe("'none'")
    expect(csp).not.toMatch(/img-src[^;]*https?:/)
  })

  it('sets nosniff, referrer policy and HSTS', () => {
    const h = buildSecurityHeaders({ frameAncestors: null })
    expect(h['X-Content-Type-Options']).toBe('nosniff')
    expect(h['Referrer-Policy']).toBe('strict-origin-when-cross-origin')
    expect(h['Strict-Transport-Security']).toBe('max-age=31536000; includeSubDomains')
  })
})

describe('validSources', () => {
  it.each([undefined, '', '*', 'https://a.example; script-src *', 'http://evil.example', 'https://a.example http:', 'https://a.example,https://b.example'])(
    'falls back for %s',
    (value) => {
      expect(validSources(value, 'https://fallback.example')).toBe('https://fallback.example')
    },
  )

  it('keeps a valid list, normalizing whitespace', () => {
    expect(validSources(' https://a.example   https://*.b.example:8443 ', 'x')).toBe('https://a.example https://*.b.example:8443')
    expect(validSources("'self'", 'x')).toBe("'self'")
  })
})

describe('setSecurityHeaders', () => {
  it('appends Vary rather than replacing it', () => {
    const headers = new Headers({ Vary: 'Origin', 'X-Content-Type-Options': 'old' })
    setSecurityHeaders(headers, buildSecurityHeaders({ frameAncestors: null }, { varyUserAgent: true }))
    expect(headers.get('vary')).toBe('Origin, User-Agent')
    expect(headers.get('x-content-type-options')).toBe('nosniff')
  })
})
