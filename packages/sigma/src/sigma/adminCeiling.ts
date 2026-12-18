import { getCachedCeiling, refreshAdminCeiling, type AdminCeiling } from '@snowflake-agents-embed/chat-core/writeback'

export const WRITEBACK_KINDS = ['setControl', 'clearControl'] as const
export type WritebackKind = (typeof WRITEBACK_KINDS)[number]

export function refreshCeiling(token?: string | null): Promise<AdminCeiling> {
  return refreshAdminCeiling({ ...(token ? { token } : {}), knownKinds: WRITEBACK_KINDS })
}

/** Refresh the ceiling, waiting at most `timeoutMs`; never throws, falls back to the cached value. */
export async function refreshCeilingWithin(token: string | null | undefined, timeoutMs: number): Promise<AdminCeiling> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<AdminCeiling>((resolve) => { timer = setTimeout(() => resolve(getCachedCeiling()), timeoutMs) })
  try {
    return await Promise.race([refreshCeiling(token).catch(() => getCachedCeiling()), timeout])
  } finally {
    clearTimeout(timer)
  }
}

/** Wait (bounded) for the server ceiling so an early reply is not judged against the deny-all default. */
export function loadAdminCeilingBeforeRender(timeoutMs = 10_000): Promise<AdminCeiling> {
  return refreshCeilingWithin(undefined, timeoutMs)
}
