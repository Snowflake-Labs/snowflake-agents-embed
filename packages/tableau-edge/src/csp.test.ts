import { describe, expect, it } from 'vitest'
import { isTableauDesktop, setCspHeaders, tableauCsp } from './csp'

const DESKTOP_UA = 'Tableau Desktop 20262.26.0819.2015; pro; libcurl-client; 64-bit; en_GB; Mac OS X 26.6.2; Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) QtWebEngine/6.5.11 Chrome/122.0.0.0 Safari/537.36'
const CHROME_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36'

describe('tableauCsp', () => {
  it('limits frame-ancestors to Tableau origins', () => {
    expect(tableauCsp()['Content-Security-Policy']).toContain('frame-ancestors https://*.online.tableau.com;')
    expect(tableauCsp(undefined, CHROME_UA)['Content-Security-Policy']).toContain('frame-ancestors https://*.online.tableau.com;')
    expect(tableauCsp()['Strict-Transport-Security']).toMatch(/max-age=\d+/)
  })

  it('omits only frame-ancestors for Tableau Desktop', () => {
    const csp = tableauCsp('https://a.example', DESKTOP_UA)['Content-Security-Policy']
    expect(csp).not.toContain('frame-ancestors')
    expect(csp).toBe(
      "default-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; object-src 'none'; base-uri 'self'",
    )
  })

  it('varies on User-Agent without clobbering an existing Vary', () => {
    const headers = new Headers({ Vary: 'Origin' })
    setCspHeaders(headers, tableauCsp())
    expect(headers.get('vary')).toBe('Origin, User-Agent')
  })
})

describe('isTableauDesktop', () => {
  it('matches only the Tableau Desktop web view', () => {
    expect(isTableauDesktop(DESKTOP_UA)).toBe(true)
    expect(isTableauDesktop(CHROME_UA)).toBe(false)
    expect(isTableauDesktop(`${CHROME_UA} QtWebEngine/6.5.11`)).toBe(false)
    expect(isTableauDesktop(`${CHROME_UA} Tableau Desktop 20262.26.0819.2015; QtWebEngine/6.5.11`)).toBe(false)
    expect(isTableauDesktop('Tableau Desktop 20262.26.0819.2015; pro; libcurl-client')).toBe(false)
    expect(isTableauDesktop(null)).toBe(false)
    expect(isTableauDesktop(undefined)).toBe(false)
  })
})

describe('validFrameAncestors', () => {
  it('falls back to the default for invalid input and drops localhost by default', async () => {
    const { validFrameAncestors } = await import('./csp')
    expect(validFrameAncestors(undefined)).toBe('https://*.online.tableau.com')
    expect(validFrameAncestors('*')).toBe('https://*.online.tableau.com')
    expect(validFrameAncestors("https://a.example; script-src *")).toBe('https://*.online.tableau.com')
    expect(validFrameAncestors('http://evil.example')).toBe('https://*.online.tableau.com')
    expect(validFrameAncestors('https://a.example http:')).toBe('https://*.online.tableau.com')
    expect(validFrameAncestors('https://a.example,https://b.example')).toBe('https://*.online.tableau.com')
    expect(validFrameAncestors('https://a.example https://*.b.example:8443')).toBe('https://a.example https://*.b.example:8443')
    expect(tableauCsp()['Content-Security-Policy']).not.toContain('localhost')
  })
})
