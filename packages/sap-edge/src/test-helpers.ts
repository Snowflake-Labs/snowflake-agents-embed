// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Test-only request builders: a browser on the edge origin (https://edge.example) framed by PARENT (an SAP origin).
export const EDGE = 'https://edge.example'
export const PARENT = 'https://s4h.sap.example:44300'
export const SECRET = 's'.repeat(48)

export const baseEnv = {
  SPCS_BASE: 'https://spcs.example',
  SPCS_PAT: 'service-pat',
  ALLOWED_ORIGIN: PARENT,
  EDGE_SESSION_SECRET: SECRET,
}

export interface BrowserInit extends RequestInit {
  origin?: string | null
  site?: string | null
}

export function browser(path: string, init: BrowserInit = {}): Request {
  const { origin = EDGE, site = 'same-origin', ...rest } = init
  const headers = new Headers(rest.headers)
  if (origin) headers.set('Origin', origin)
  if (site) headers.set('Sec-Fetch-Site', site)
  if (rest.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  return new Request(`${EDGE}${path}`, { ...rest, headers })
}

export function mintRequest(path: string, body: unknown, init: BrowserInit = {}): Request {
  return browser(path, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), ...init })
}
