import { hostFetch } from '@snowflake-agents-embed/chat-core/api/hostFetch'
import { WRITEBACK_KINDS, type WritebackKind } from './writeback.js'

export interface AdminCeiling {
  allowSummaryData: boolean
  maxSummaryRows: number
  allowWriteback: boolean
  writebackKinds: WritebackKind[]
}

export const DEFAULT_CEILING: AdminCeiling = {
  allowSummaryData: true,
  maxSummaryRows: 500,
  allowWriteback: false,
  writebackKinds: [],
}

export const ADMIN_CEILING_STORAGE_KEY = 'agents-embed-admin-ceiling'

let cached: AdminCeiling = { ...DEFAULT_CEILING }

export function parseAdminCeiling(raw: unknown): AdminCeiling {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_CEILING }
  const rec = raw as Record<string, unknown>
  const kinds = Array.isArray(rec.writebackKinds)
    ? rec.writebackKinds.filter((k): k is WritebackKind => (WRITEBACK_KINDS as readonly string[]).includes(String(k)))
    : DEFAULT_CEILING.writebackKinds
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
    sessionStorage.setItem(ADMIN_CEILING_STORAGE_KEY, JSON.stringify(next))
  } catch { /* private mode / opaque origin */ }
}

export function readStoredCeiling(): AdminCeiling | null {
  try {
    const raw = sessionStorage.getItem(ADMIN_CEILING_STORAGE_KEY)
    if (!raw) return null
    return parseAdminCeiling(JSON.parse(raw))
  } catch {
    return null
  }
}

export async function refreshAdminCeiling(token?: string | null): Promise<AdminCeiling> {
  // hostFetch gives this the same remint-once-on-401 path as every other /api call.
  const res = await hostFetch(token ?? '', new URL('/api/config', window.location.href).toString(), {
    credentials: 'omit',
  })
  if (!res.ok) return cached
  const next = parseAdminCeiling(await res.json())
  setCachedCeiling(next)
  return next
}

/** Wait (bounded) for the server ceiling so an early agent reply is not evaluated against the deny-all default. */
export async function loadAdminCeilingBeforeRender(timeoutMs = 10_000): Promise<AdminCeiling> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<AdminCeiling>((resolve) => { timer = setTimeout(() => resolve(cached), timeoutMs) })
  try {
    return await Promise.race([refreshAdminCeiling().catch(() => cached), timeout])
  } finally {
    clearTimeout(timer)
  }
}

/** Tableau rejects a missing payload; use a space when the ceiling is still the default. */
export function configureDialogPayload(): string {
  const stored = readStoredCeiling() ?? cached
  if (stored.allowWriteback === DEFAULT_CEILING.allowWriteback && stored.writebackKinds.length === 0) {
    return ' '
  }
  return JSON.stringify(stored)
}
