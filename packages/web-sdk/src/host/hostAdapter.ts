// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { createHostAdapter } from '@snowflake-agents-embed/chat-core/host/createHostAdapter'
import { renderWebExtension } from '../web/actions.js'

// The SPA is served by the edge, so /api and /session are same-origin. Dictation starts blocked and
// is unblocked only when the embedder granted the iframe the microphone (allowMicrophone).
const handle = createHostAdapter({
  platform: 'web-sdk',
  productName: 'Snowflake agent chat',
  dictationBlocked: true,
  sessionHeader: 'X-Edge-Session',
  authHeaders: (token): Record<string, string> => (token ? { 'X-Edge-Session': token } : {}),
  baseUrl: () => '',
  renderMessageExtension: (block) => renderWebExtension(block),
})

export const webSdkHostAdapter = handle.adapter
export const setWebSdkOnUnauthorized = handle.setOnUnauthorized

/** chat-core reads the flag at render, so setting it before the first render is enough. */
export function setDictationAllowed(allowed: boolean): void {
  webSdkHostAdapter.dictationBlocked = !allowed
}
