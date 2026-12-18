import type { ReactNode } from 'react'
import { ActionChip } from './ActionChip.js'
import type { WritebackRegistration } from './fence.js'
import type { MessageExtensionBlock } from '../host/hostAdapter.js'

/**
 * Build a `HostAdapter.renderMessageExtension` for a host's registrations. Fences with other
 * languages return null so default code rendering applies.
 */
export function createWritebackExtension(
  registrations: readonly WritebackRegistration[],
): (block: MessageExtensionBlock) => ReactNode | null {
  const byLang = new Map(registrations.map((r) => [r.fenceLanguage, r]))
  return (block) => {
    const reg = byLang.get(block.language)
    return reg ? <ActionChip raw={block.text} registration={reg} streaming={block.streaming} autoApplyScope={block.autoApplyScope} /> : null
  }
}
