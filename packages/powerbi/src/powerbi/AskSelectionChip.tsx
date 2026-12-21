import { startDraftThread } from '@snowflake-agents-embed/chat-core/host/mountHost'
import { useVisualState } from './visualState.js'

export function askDraft(selectionCount: number): string {
  return `Tell me about the ${selectionCount} mark${selectionCount === 1 ? '' : 's'} I have selected in this report, and what stands out.`
}

/** Power BI cannot add items to other visuals' context menus, so a fresh selection surfaces this instead. */
export function AskSelectionChip() {
  const count = useVisualState((s) => s.selectionCount)
  if (count <= 0) return null
  const ask = () => startDraftThread(askDraft(count))
  return (
    <button
      type="button"
      onClick={ask}
      style={{ position: 'absolute', right: 8, bottom: 8, zIndex: 10, borderRadius: 999, padding: '4px 12px', border: '1px solid currentColor', background: 'var(--surface, #fff)', cursor: 'pointer' }}
    >
      Ask about this selection
    </button>
  )
}
