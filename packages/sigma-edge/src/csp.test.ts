import { describe, expect, it } from 'vitest'
import { setCspHeaders, sigmaCsp, validFrameAncestors } from './csp'

const DEFAULT = 'https://app.sigmacomputing.com https://*.sigmacomputing.com'

describe('sigmaCsp', () => {
  it('limits frame-ancestors to Sigma origins', () => {
    expect(sigmaCsp()['Content-Security-Policy']).toContain(`frame-ancestors ${DEFAULT};`)
    expect(sigmaCsp()['Strict-Transport-Security']).toMatch(/max-age=\d+/)
  })

  it('honours a validated SIGMA_FRAME_ANCESTORS override', () => {
    expect(sigmaCsp('https://a.example')['Content-Security-Policy']).toContain('frame-ancestors https://a.example;')
  })

  it('does not vary on User-Agent and keeps an existing Vary', () => {
    const headers = new Headers({ Vary: 'Origin' })
    setCspHeaders(headers, sigmaCsp())
    expect(headers.get('vary')).toBe('Origin')
  })
})

describe('validFrameAncestors', () => {
  it('falls back to the default for invalid input and drops localhost by default', () => {
    expect(validFrameAncestors(undefined)).toBe(DEFAULT)
    expect(validFrameAncestors('*')).toBe(DEFAULT)
    expect(validFrameAncestors('https://a.example; script-src *')).toBe(DEFAULT)
    expect(validFrameAncestors('http://evil.example')).toBe(DEFAULT)
    expect(validFrameAncestors('https://a.example http:')).toBe(DEFAULT)
    expect(validFrameAncestors('https://a.example,https://b.example')).toBe(DEFAULT)
    expect(validFrameAncestors('https://a.example https://*.b.example:8443')).toBe('https://a.example https://*.b.example:8443')
    expect(sigmaCsp()['Content-Security-Policy']).not.toContain('localhost')
  })
})
