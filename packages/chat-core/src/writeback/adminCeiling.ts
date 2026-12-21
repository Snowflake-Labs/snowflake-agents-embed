import { hostFetch } from '../api/hostFetch.js'
import { getHostAdapter } from '../host/hostAdapter.js'
import { hostStorage } from '../host/storage.js'

export interface AdminCeiling {
  allowSummaryData: boolean
  maxSummaryRows: number
  allowWriteback: boolean
  writebackKinds: string[]
}

export const DEFAULT_CEILING: AdminCeiling = {
  allowSummaryData: true,
  maxSummaryRows: 500,
  allowWriteback: false,
  writebackKinds: [],
}

export const ADMIN_CEILING_STORAGE_KEY = 'agents-embed-admin-ceiling'

let cached: AdminCeiling = { ...DEFAULT_CEILING }
const listeners = new Set<(c: AdminCeiling) => void>()

/** `knownKinds`, when given, drops kinds the host does not implement. */
export function parseAdminCeiling(raw: unknown, knownKinds?: readonly string[]): AdminCeiling {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_CEILING, writebackKinds: [] }
  const rec = raw as Record<string, unknown>
  const kinds = Array.isArray(rec.writebackKinds)
    ? rec.writebackKinds.map(String).filter((k) => !knownKinds || knownKinds.includes(k))
    : []
  const max = Number(rec.maxSummaryRows)
  return {
    allowSummaryData: typeof rec.allowSummaryData === 'boolean' ? rec.allowSummaryData : DEFAULT_CEILING.allowSummaryData,
    maxSummaryRows: Number.isFinite(max) ? Math.max(1, Math.min(Math.trunc(max), 10_000)) : DEFAULT_CEILING.maxSummaryRows,
    allowWriteback: rec.allowWriteback === true,
    writebackKinds: kinds,
  }
}

export function getCachedCeiling(): AdminCeiling {
  return cached
}

export function setCachedCeiling(next: AdminCeiling): void {
  cached = next
  try {
    hostStorage('session').setItem(ADMIN_CEILING_STORAGE_KEY, JSON.stringify(next))
  } catch { /* storage is best-effort */ }
  listeners.forEach((l) => l(next))
}

export function subscribeCeiling(listener: (c: AdminCeiling) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function readStoredCeiling(knownKinds?: readonly string[]): AdminCeiling | null {
  try {
    const raw = hostStorage('session').getItem(ADMIN_CEILING_STORAGE_KEY)
    return raw ? parseAdminCeiling(JSON.parse(raw), knownKinds) : null
  } catch {
    return null
  }
}

/**
 * Fetch `/api/config` through the host adapter and cache it. Keeps the cached value on a non-OK response.
 * With a token, a 401 remints once (hostFetch), so an expired credential does not leave write-back off.
 */
export async function refreshAdminCeiling(opts: { token?: string; knownKinds?: readonly string[] } = {}): Promise<AdminCeiling> {
  const host = getHostAdapter()
  const url = `${host.baseUrl()}/api/config`
  const res = opts.token
    ? await hostFetch(opts.token, url, { credentials: 'omit' })
    : await fetch(url, { headers: host.headers(opts.token), credentials: 'omit' })
  if (!res.ok) return cached
  const next = parseAdminCeiling(await res.json(), opts.knownKinds)
  setCachedCeiling(next)
  return next
}

/** Test helper: back to the default (writeback off) ceiling. */
export function resetCachedCeiling(): void {
  cached = { ...DEFAULT_CEILING, writebackKinds: [] }
  listeners.clear()
}
