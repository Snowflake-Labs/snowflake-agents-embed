import { getCachedCeiling } from '@snowflake-agents-embed/chat-core/writeback'
import { authorKinds } from './actions.js'

/** Server ceiling ∩ the plugin author's kinds; both default-deny. ABAP re-checks ZSFAGENTS_CFG on every action. */
export function allowedWritebackKinds(): string[] {
  const ceiling = getCachedCeiling()
  if (!ceiling.allowWriteback) return []
  const author = authorKinds()
  return ceiling.writebackKinds.filter((k) => author.includes(k))
}
