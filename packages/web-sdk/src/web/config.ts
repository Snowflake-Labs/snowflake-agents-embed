// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// One /api/config read per mint: the chat-core admin ceiling plus the page-context switch.
import { getHostAdapter } from '@snowflake-agents-embed/chat-core/host/hostAdapter'
import { parseAdminCeiling, setCachedCeiling } from '@snowflake-agents-embed/chat-core/writeback'
import { setEmbedState } from '../host/state.js'

/** Keeps the cached values on a non-OK response. Custom kinds pass through: no knownKinds filter. */
export async function refreshServerConfig(token: string): Promise<void> {
  const host = getHostAdapter()
  const res = await fetch(`${host.baseUrl()}/api/config`, { headers: host.headers(token), credentials: 'omit' })
  if (!res.ok) return
  const raw = (await res.json()) as Record<string, unknown> | null
  setCachedCeiling(parseAdminCeiling(raw))
  setEmbedState({ allowPageContext: raw?.allowPageContext === true })
}
