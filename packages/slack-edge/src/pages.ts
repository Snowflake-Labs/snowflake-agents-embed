// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Page headers: the SPA policy for everything, and a no-script policy for the /link pages,
// which carry one-time codes in their URLs.
import { buildSecurityHeaders } from '@snowflake-agents-embed/edge-core/security-headers'

const LINK_PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"

function isLinkPath(pathname: string): boolean {
  return pathname === '/link' || pathname.startsWith('/link/')
}

/** The SPA opens in a browser tab, never in a frame. */
export function slackSecurityHeaders(request: Request): Record<string, string> {
  const base = buildSecurityHeaders({ frameAncestors: "'none'" })
  if (!isLinkPath(new URL(request.url).pathname)) return base
  return { ...base, 'Content-Security-Policy': LINK_PAGE_CSP, 'Referrer-Policy': 'no-referrer' }
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
}

export function page(title: string, message: string, status = 200, headers: Record<string, string> = {}): Response {
  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>body{font:16px system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;color:#1d1c1d}</style></head><body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></body></html>`
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': LINK_PAGE_CSP,
      'Referrer-Policy': 'no-referrer',
      ...headers,
    },
  })
}
