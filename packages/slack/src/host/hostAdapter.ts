import { createHostAdapter } from '@snowflake-agents-embed/chat-core/host/createHostAdapter'

// The browser holds only the X-Edge-Session handle; the edge attaches every credential.
const handle = createHostAdapter({
  platform: 'slack',
  productName: 'Snowflake Agents for Slack (Unofficial)',
  sessionHeader: 'X-Edge-Session',
  authHeaders: (token): Record<string, string> => (token ? { 'X-Edge-Session': token } : {}),
})

export const slackHostAdapter = handle.adapter
export const setSlackOnUnauthorized = handle.setOnUnauthorized
