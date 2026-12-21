// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { getCachedCeiling } from '@snowflake-agents-embed/chat-core/writeback'
import { getEmbedState } from '../host/state.js'

/** WEB_SDK_ACTION_CEILING ∩ the page's allowedActions; both default-deny. */
export function effectiveActions(): string[] {
  const ceiling = getCachedCeiling()
  if (!ceiling.allowWriteback) return []
  const page = getEmbedState().allowedActions
  return ceiling.writebackKinds.filter((k) => page.includes(k))
}
