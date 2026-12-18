/**
 * The SAP-side bridge frames this page as `<edge>/embed/?inst=<SAP origin>` (the origin keeps its port, e.g.
 * https://host:44300). `inst` pins the postMessage peer; it must be a bare https origin and, where the browser
 * reports it, the actual framing origin. The edge's frame-ancestors and its session-mint allowlist are the real gates.
 */
const LOCAL_HOST = /^(localhost|127\.0\.0\.1)$/

export function isTrustedParentOrigin(
  origin: string,
  ancestor: string | undefined = globalThis.location?.ancestorOrigins?.[0],
  allowLocal = import.meta.env.VITE_ALLOW_LOCAL_PARENT === '1',
): boolean {
  let u: URL
  try {
    u = new URL(origin)
  } catch {
    return false
  }
  if (u.origin !== origin || u.username || u.password) return false
  if (ancestor !== undefined && ancestor !== origin) return false
  if (u.protocol === 'https:') return true
  return allowLocal && u.protocol === 'http:' && LOCAL_HOST.test(u.hostname)
}

export interface PageParams {
  parentOrigin: string | null
}

export function readPageParams(search: string = globalThis.location?.search ?? ''): PageParams {
  const inst = new URLSearchParams(search).get('inst')
  return { parentOrigin: inst && isTrustedParentOrigin(inst) ? inst : null }
}

export const pageParams: PageParams = readPageParams()
