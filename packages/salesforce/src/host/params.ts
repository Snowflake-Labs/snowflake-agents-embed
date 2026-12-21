/**
 * The Visualforce page loads this bundle with `?lex=<Lightning origin>&edge=<edge origin>`.
 * Both are validated here: `lex` pins the postMessage peer, `edge` is where the page sends API calls.
 */

const LIGHTNING_HOST = /\.(lightning\.force\.com|my\.salesforce\.com|my\.salesforce-setup\.com|builder\.salesforce-experience\.com)$/
const LOCAL_HOST = /^(localhost|127\.0\.0\.1)$/

export function isTrustedParentOrigin(origin: string, allowLocal = import.meta.env.VITE_ALLOW_LOCAL_PARENT === '1'): boolean {
  let u: URL
  try {
    u = new URL(origin)
  } catch {
    return false
  }
  if (u.origin !== origin || u.username || u.password) return false
  if (u.protocol === 'https:' && LIGHTNING_HOST.test(u.hostname)) return true
  return allowLocal && u.protocol === 'http:' && LOCAL_HOST.test(u.hostname)
}

/** A bare https origin (http only for localhost when local parents are allowed), else ''. */
export function parseEdgeBase(value: string | null, allowLocal = import.meta.env.VITE_ALLOW_LOCAL_PARENT === '1'): string {
  if (!value) return ''
  try {
    const u = new URL(value)
    if (u.origin !== value.replace(/\/$/, '') || u.username || u.password) return ''
    if (u.protocol === 'https:') return u.origin
    if (allowLocal && u.protocol === 'http:' && LOCAL_HOST.test(u.hostname)) return u.origin
  } catch { /* malformed */ }
  return ''
}

export interface PageParams {
  parentOrigin: string | null
  edgeBase: string
}

export function readPageParams(search: string = globalThis.location?.search ?? ''): PageParams {
  const q = new URLSearchParams(search)
  const lex = q.get('lex')
  return {
    parentOrigin: lex && isTrustedParentOrigin(lex) ? lex : null,
    edgeBase: parseEdgeBase(q.get('edge')),
  }
}

const params = readPageParams()

export const pageParams: PageParams = params
