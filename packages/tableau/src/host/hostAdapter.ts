import { createHostAdapter } from '@snowflake-agents-embed/chat-core/host/createHostAdapter'
import { createElement } from 'react'
import { TableauActionChip } from '../tableau/TableauActionChip.js'

// Behind the edge the token is the X-Edge-Session handle; the edge attaches every credential.
// Direct mode (no edge, e.g. vite dev against the server) sends the OAuth sid as before.
let direct = false

export function isTableauDirectMode(): boolean {
  return direct
}

export function setTableauDirectMode(next: boolean): void {
  direct = next
}

const handle = createHostAdapter({
  platform: 'tableau',
  productName: 'Snowflake Agents for Tableau (Unofficial)',
  dictationBlocked: true,
  sessionHeader: 'X-Edge-Session',
  authHeaders: (token): Record<string, string> => {
    if (!token) return {}
    return direct ? { 'X-User-Access-Token': token } : { 'X-Edge-Session': token }
  },
  renderMessageExtension: ({ language, text, streaming, autoApplyScope }) => {
    if (language !== 'tableau-action') return null
    return createElement(TableauActionChip, { raw: text, streaming, autoApplyScope })
  },
})

export const tableauHostAdapter = handle.adapter
export const setTableauOnUnauthorized = handle.setOnUnauthorized
