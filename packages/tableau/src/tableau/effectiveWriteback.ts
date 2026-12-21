import { getCachedCeiling } from './adminCeiling.js'
import { authorWritebackKinds, type WritebackCeiling, type WritebackKind } from './writeback.js'

export function allowedWritebackKinds(): WritebackKind[] {
  const ceiling = getCachedCeiling()
  if (!ceiling.allowWriteback) return []
  const author = authorWritebackKinds()
  return ceiling.writebackKinds.filter((k) => author.includes(k))
}

export function effectiveCeiling(): WritebackCeiling {
  const kinds = allowedWritebackKinds()
  return { allowWriteback: kinds.length > 0, writebackKinds: kinds }
}
