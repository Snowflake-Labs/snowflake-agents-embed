import { getCachedCeiling } from '@snowflake-agents-embed/chat-core/writeback'
import { authorKinds } from './actions.js'

/** Server ceiling ∩ the project admin's kinds (plus navigation); both default-deny. */
export function allowedWritebackKinds(): string[] {
  const ceiling = getCachedCeiling()
  if (!ceiling.allowWriteback) return []
  const author = authorKinds()
  return ceiling.writebackKinds.filter((k) => author.includes(k))
}
