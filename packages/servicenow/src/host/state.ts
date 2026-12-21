/** What the edge told this frame at boot (/session/info): the auth mode and whether history is per user. */
export type EdgeAuthMode = 'external-oauth' | 'snowflake-oauth' | 'keypair-service' | 'pat' | 'local-pat'

const MODES: readonly EdgeAuthMode[] = ['external-oauth', 'snowflake-oauth', 'keypair-service', 'pat', 'local-pat']

export interface EdgeInfo {
  mode: EdgeAuthMode
  perUserHistory: boolean
}

let info: EdgeInfo = { mode: 'external-oauth', perUserHistory: true }

export const getEdgeInfo = (): EdgeInfo => info

export function setEdgeInfo(raw: unknown): void {
  const r = (raw ?? {}) as { mode?: unknown; perUserHistory?: unknown }
  const mode = MODES.includes(r.mode as EdgeAuthMode) ? (r.mode as EdgeAuthMode) : 'external-oauth'
  info = { mode, perUserHistory: r.perUserHistory === true }
}

export async function loadEdgeInfo(fetcher: typeof fetch = fetch): Promise<void> {
  const res = await fetcher('/session/info', { credentials: 'omit' })
  if (!res.ok) throw new Error(`session info failed (${res.status})`)
  setEdgeInfo(await res.json())
}

export function isUserMode(mode: EdgeAuthMode): boolean {
  return mode === 'external-oauth' || mode === 'snowflake-oauth'
}

/** Test helper. */
export function resetEdgeInfo(): void {
  info = { mode: 'external-oauth', perUserHistory: true }
}
