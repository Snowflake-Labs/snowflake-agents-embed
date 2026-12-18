import { createHostAdapter } from '@snowflake-agents-embed/chat-core/host/createHostAdapter'
import { renderSalesforceExtension } from '../salesforce/actions.js'
import { pageParams } from './params.js'

// The page is served from the Visualforce origin, so API calls go to the edge by absolute URL.
// Empty in dev: the Vite proxy answers same-origin.
const handle = createHostAdapter({
  platform: 'salesforce',
  productName: 'Snowflake Agents for Salesforce (Unofficial)',
  dictationBlocked: true,
  sessionHeader: 'X-Edge-Session',
  authHeaders: (token): Record<string, string> => (token ? { 'X-Edge-Session': token } : {}),
  baseUrl: () => pageParams.edgeBase,
  renderMessageExtension: (block) => renderSalesforceExtension(block),
})

export const salesforceHostAdapter = handle.adapter
export const setSalesforceOnUnauthorized = handle.setOnUnauthorized
