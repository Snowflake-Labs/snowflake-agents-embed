import { createHostAdapter } from '@snowflake-agents-embed/chat-core/host/createHostAdapter'
import { renderJiraExtension } from '../jira/actions.js'

// The SPA is served from the Forge CDN, so API calls go to the edge by absolute URL (manifest
// permissions.external.fetch.client allows it). Empty in dev: the Vite proxy answers same-origin.
export const edgeBase = (): string => (import.meta.env.VITE_JIRA_EDGE_URL ?? '').replace(/\/$/, '')

const handle = createHostAdapter({
  platform: 'jira',
  productName: 'Snowflake Agents for Jira (Unofficial)',
  // The Custom UI iframe has no microphone permission.
  dictationBlocked: true,
  sessionHeader: 'X-Edge-Session',
  authHeaders: (token): Record<string, string> => (token ? { 'X-Edge-Session': token } : {}),
  baseUrl: edgeBase,
  renderMessageExtension: ({ language, text }) => renderJiraExtension({ language, text }),
})

export const jiraHostAdapter = handle.adapter
export const setJiraOnUnauthorized = handle.setOnUnauthorized
