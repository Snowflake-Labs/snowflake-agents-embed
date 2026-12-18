import { describe, expect, it } from 'vitest'
import { escapeHtml, page, slackSecurityHeaders } from './pages'

describe('slackSecurityHeaders', () => {
  it('forbids framing the SPA', () => {
    const h = slackSecurityHeaders(new Request('https://edge.example/'))
    expect(h['Content-Security-Policy']).toContain("frame-ancestors 'none'")
  })

  it('gives /link pages a no-script policy and no referrer', () => {
    for (const p of ['/link', '/link/start?code=x']) {
      const h = slackSecurityHeaders(new Request(`https://edge.example${p}`))
      expect(h['Content-Security-Policy']).toContain("default-src 'none'")
      expect(h['Content-Security-Policy']).not.toContain('script-src')
      expect(h['Referrer-Policy']).toBe('no-referrer')
    }
    expect(slackSecurityHeaders(new Request('https://edge.example/linker'))['Content-Security-Policy']).not.toContain(
      "default-src 'none'",
    )
  })
})

describe('page', () => {
  it('escapes the title and message', async () => {
    expect(escapeHtml(`<a href="x">'&`)).toBe('&#60;a href=&#34;x&#34;&#62;&#39;&#38;')
    const res = page('<t>', '<script>alert(1)</script>', 400, { 'X-Test': '1' })
    expect(res.status).toBe(400)
    expect(res.headers.get('Content-Type')).toContain('text/html')
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(res.headers.get('X-Test')).toBe('1')
    const html = await res.text()
    expect(html).not.toContain('<script>')
    expect(html).toContain('&#60;script&#62;')
  })
})
