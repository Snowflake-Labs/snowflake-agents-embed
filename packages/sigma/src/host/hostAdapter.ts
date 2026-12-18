import { createHostAdapter } from '@snowflake-agents-embed/chat-core/host/createHostAdapter'
import { renderSigmaExtension } from '../sigma/writeback.js'

// Behind the edge the token is the X-Edge-Session handle; the edge attaches every credential.
// Direct mode (no edge, e.g. vite dev against the server) sends the OAuth sid as before.
let direct = false

export function isSigmaDirectMode(): boolean {
  return direct
}

export function setSigmaDirectMode(next: boolean): void {
  direct = next
}

const handle = createHostAdapter({
  platform: 'sigma',
  productName: 'Snowflake Agents for Sigma (Unofficial)',
  dictationBlocked: true,
  sessionHeader: 'X-Edge-Session',
  authHeaders: (token): Record<string, string> => {
    if (!token) return {}
    return direct ? { 'X-User-Access-Token': token } : { 'X-Edge-Session': token }
  },
  renderMessageExtension: renderSigmaExtension,
})

export const adapter = handle.adapter
export const setOnUnauthorized = handle.setOnUnauthorized
