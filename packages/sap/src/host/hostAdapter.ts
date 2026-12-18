import { createHostAdapter } from '@snowflake-agents-embed/chat-core/host/createHostAdapter'
import { renderSapExtension } from '../sap/actions.js'

// The edge serves this page at /embed/, so API calls are same-origin.
const handle = createHostAdapter({
  platform: 'sap',
  productName: 'Snowflake Agents for SAP (Unofficial)',
  dictationBlocked: true,
  sessionHeader: 'X-Edge-Session',
  authHeaders: (token): Record<string, string> => (token ? { 'X-Edge-Session': token } : {}),
  baseUrl: () => '',
  renderMessageExtension: (block) => renderSapExtension(block),
})

export const sapHostAdapter = handle.adapter
export const setSapOnUnauthorized = handle.setOnUnauthorized
