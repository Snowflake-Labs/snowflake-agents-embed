import { useEffect, useState } from 'react'
import { takeAutoApplySlot } from '@snowflake-agents-embed/chat-core/writeback'
import { getCachedCeiling } from './adminCeiling.js'
import { applyTableauAction, authorWritebackKinds, parseTableauAction, type TableauAction } from './writeback.js'

const executed = new Map<string, Promise<string>>()

export function resetExecutedActions(): void {
  executed.clear()
}

function startRun(key: string, action: TableauAction): Promise<string> {
  let run = executed.get(key)
  if (!run) {
    run = applyTableauAction(action)
    executed.set(key, run)
  }
  return run
}

/**
 * `autoApplyScope` is set only for an answer streamed live in this page session (chat-core). Only
 * then does an action run without a click, once, and for at most MAX_AUTO_APPLY_FENCES per answer.
 * History, forks and refreshed threads show Apply/Cancel. An action already run this session shows
 * its result and never runs again.
 */
export function TableauActionChip({ raw, streaming = false, autoApplyScope }: { raw: string; streaming?: boolean; autoApplyScope?: string }) {
  const [message, setMessage] = useState('')
  const [run, setRun] = useState<Promise<string> | null>(null)
  const [cancelled, setCancelled] = useState(false)
  const parsed = parseTableauAction(raw, getCachedCeiling(), authorWritebackKinds())
  const key = parsed.ok ? JSON.stringify(parsed.action) : ''

  useEffect(() => {
    if (streaming || !parsed.ok || run) return
    const prior = executed.get(key)
    if (prior) setRun(prior)
    else if (takeAutoApplySlot(autoApplyScope, key)) setRun(startRun(key, parsed.action))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, streaming, autoApplyScope])

  useEffect(() => {
    if (!run || !parsed.ok) return
    let live = true
    setMessage(parsed.action.action === 'clearFilter' ? 'Clearing filter…' : `Applying ${parsed.action.action}…`)
    run.then((m) => live && setMessage(m)).catch((err: Error) => live && setMessage(err.message))
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run])

  if (streaming) return <span className="host-action-status tableau-action-status">Preparing action…</span>
  if (!parsed.ok) return <span className="host-action-error tableau-action-error">{parsed.error}</span>
  if (cancelled) return <span className="host-action-status tableau-action-status">Cancelled; nothing changed.</span>
  if (!run) {
    return (
      <span className="writeback-action-chip tableau-action-chip">
        <span className="writeback-action-prompt">Apply {parsed.action.action}?</span>
        <span className="writeback-action-buttons">
          <button type="button" className="writeback-confirm" onClick={() => setRun(startRun(key, parsed.action))}>Confirm</button>
          <button type="button" className="writeback-cancel" onClick={() => setCancelled(true)}>Cancel</button>
        </span>
      </span>
    )
  }
  return <span className="host-action-status tableau-action-status">{message || 'Applying…'}</span>
}
