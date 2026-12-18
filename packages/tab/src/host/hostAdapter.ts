// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { createHostAdapter } from '@snowflake-agents-embed/chat-core/host/createHostAdapter'

// Production: the browser holds only the opaque edge session (set by useTeamsAuth from the
// /token/exchange response); the edge swaps it for the SPCS PAT and the user's Snowflake token.
// local-pat (dev) talks to the local server directly with the PAT itself.
const handle = createHostAdapter({
  platform: 'teams',
  productName: 'Snowflake Agent for Teams (Unofficial)',
  dictationBlocked: true,
  baseUrl: () => import.meta.env.VITE_SPCS_BASE ?? '',
  sessionHeader: 'X-Edge-Session',
  authHeaders: (token): Record<string, string> =>
    import.meta.env.VITE_AUTH_MODE === 'local-pat'
      ? { Authorization: `Snowflake Token="${token ?? ''}"`, 'X-User-Access-Token': token ?? '' }
      : {},
})

export const tabHostAdapter = handle.adapter
export const setTabEdgeSession = handle.setSession
export const setTabOnUnauthorized = handle.setOnUnauthorized
