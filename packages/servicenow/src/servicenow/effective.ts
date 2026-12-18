import { getCachedCeiling } from '@snowflake-agents-embed/chat-core/writeback'
import { authorKinds } from './actions.js'

/** Server ceiling ∩ page author's kinds; both default-deny. The instance re-checks its own ceiling on every action. */
export function allowedWritebackKinds(): string[] {
  const ceiling = getCachedCeiling()
  if (!ceiling.allowWriteback) return []
  const author = authorKinds()
  return ceiling.writebackKinds.filter((k) => author.includes(k))
}
