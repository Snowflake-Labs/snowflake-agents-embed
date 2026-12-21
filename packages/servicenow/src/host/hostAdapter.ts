import { createHostAdapter } from '@snowflake-agents-embed/chat-core/host/createHostAdapter'
import { renderServiceNowExtension } from '../servicenow/actions.js'

// The edge serves this page at /embed/, so API calls are same-origin.
const handle = createHostAdapter({
  platform: 'servicenow',
  productName: 'Snowflake Agents for ServiceNow (Unofficial)',
  dictationBlocked: true,
  sessionHeader: 'X-Edge-Session',
  authHeaders: (token): Record<string, string> => (token ? { 'X-Edge-Session': token } : {}),
  baseUrl: () => '',
  renderMessageExtension: (block) => renderServiceNowExtension(block),
})

export const servicenowHostAdapter = handle.adapter
export const setServiceNowOnUnauthorized = handle.setOnUnauthorized
