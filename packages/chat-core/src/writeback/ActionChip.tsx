import { useEffect, useReducer, useRef } from 'react'
import { getCachedCeiling, subscribeCeiling } from './adminCeiling.js'
import { chipReducer, IDLE_CHIP, shouldAutoApply } from './chipState.js'
import { parseWritebackFence, type WritebackAction, type WritebackRegistration } from './fence.js'
import { MAX_AUTO_APPLY_FENCES } from './autoApplyBudget.js'

export { MAX_AUTO_APPLY_FENCES }

// A remount (e.g. the streaming bubble becoming the committed message) resets per-instance state, so
// auto-runs are also deduped by fence text for a short window. A deduped chip mirrors the first run's outcome.
const AUTO_RUN_WINDOW_MS = 30_000
/** Bounds the per-answer ledger; the oldest answers are forgotten first. */
const MAX_LEDGER_SCOPES = 200

interface AutoRun {
  t: number
  outcome?: { ok: boolean; message: string }
  listeners: Set<(o: { ok: boolean; message: string }) => void>
}
const recentAutoRuns = new Map<string, AutoRun>()
/**
 * Per answer (scope = the live turn's id), every fence that auto-ran in this page session. Unlike
 * the 30 s window this never expires, so switching forks or remounting a live answer later never
 * runs its actions again; it also counts runs for MAX_AUTO_APPLY_FENCES.
 */
const ledger = new Map<string, Map<string, AutoRun>>()

type Claim =
  | { owner: true; settle: (ok: boolean, message: string) => void }
  | { owner: false; entry: AutoRun }
  | { owner: false; entry: null }

function claimAutoRun(scope: string, key: string): Claim {
  const now = Date.now()
  for (const [k, e] of recentAutoRuns) if (now - e.t > AUTO_RUN_WINDOW_MS) recentAutoRuns.delete(k)
  const runs = ledger.get(scope)
  const seen = runs?.get(key)
  if (seen) return { owner: false, entry: seen }
  if (runs && runs.size >= MAX_AUTO_APPLY_FENCES) return { owner: false, entry: null }
  const record = (e: AutoRun) => {
    if (runs) runs.set(key, e)
    else {
      ledger.set(scope, new Map([[key, e]]))
      if (ledger.size > MAX_LEDGER_SCOPES) ledger.delete(ledger.keys().next().value!)
    }
  }
  const existing = recentAutoRuns.get(key)
  if (existing) {
    record(existing)
    return { owner: false, entry: existing }
  }
  const entry: AutoRun = { t: now, listeners: new Set() }
  recentAutoRuns.set(key, entry)
  record(entry)
  return {
    owner: true,
    settle: (ok, message) => {
      entry.outcome = { ok, message }
      entry.listeners.forEach((l) => l(entry.outcome!))
    },
  }
}

/** Test-only: forget recorded auto-runs. */
export function resetAutoRunsForTest(): void {
  recentAutoRuns.clear()
  ledger.clear()
}

function isCompleteJson(raw: string): boolean {
  try {
    JSON.parse(raw)
    return true
  } catch {
    return false
  }
}

/**
 * Renders one write-back fence. The fence is re-validated against the live admin ceiling
 * both on render and again at execution time, so a ceiling tightened mid-session wins.
 *
 * `autoApplyScope` is the id of an answer that streamed live in this page session. Only then may
 * an `autoApplyKinds` action run without a click, once per answer and fence, and for at most
 * MAX_AUTO_APPLY_FENCES fences per answer. Without it (history, reasoning text, anything else)
 * the chip always waits for Confirm.
 */
export function ActionChip({ raw, registration, streaming = false, autoApplyScope }: {
  raw: string
  registration: WritebackRegistration
  streaming?: boolean
  autoApplyScope?: string
}) {
  const [state, dispatch] = useReducer(chipReducer, IDLE_CHIP)
  const [, bump] = useReducer((n: number) => n + 1, 0)
  const autoStarted = useRef(false)

  useEffect(() => subscribeCeiling(bump), [])

  const authorKinds = () => registration.authorKinds?.() ?? registration.kinds
  const parsed = parseWritebackFence(raw, registration, getCachedCeiling(), authorKinds())
  const auto = !!autoApplyScope && parsed.ok && shouldAutoApply(parsed.action.action, registration)

  const run = (action: WritebackAction, startMessage: string, settle?: (ok: boolean, message: string) => void) => {
    const live = parseWritebackFence(raw, registration, getCachedCeiling(), authorKinds())
    if (!live.ok) {
      dispatch({ type: 'apply', message: '' })
      dispatch({ type: 'error', message: live.error })
      settle?.(false, live.error)
      return
    }
    dispatch({ type: 'apply', message: startMessage })
    void registration.execute(action).then(
      (message) => {
        dispatch({ type: 'done', message })
        settle?.(true, message)
      },
      (err: unknown) => {
        const message = err instanceof Error ? err.message : String(err)
        dispatch({ type: 'error', message })
        settle?.(false, message)
      },
    )
  }

  useEffect(() => {
    if (!auto || !autoApplyScope || autoStarted.current || !parsed.ok) return
    autoStarted.current = true
    const claim = claimAutoRun(autoApplyScope, `${registration.fenceLanguage}\u0000${raw}`)
    if (!claim.owner && !claim.entry) return
    if (!claim.owner) {
      const show = (o: { ok: boolean; message: string }) => dispatch(o.ok ? { type: 'done', message: o.message } : { type: 'error', message: o.message })
      dispatch({ type: 'apply', message: `Applying ${parsed.action.action}…` })
      if (claim.entry.outcome) show(claim.entry.outcome)
      else claim.entry.listeners.add(show)
      return
    }
    run(parsed.action, `Applying ${parsed.action.action}…`, claim.settle)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto])

  // The fence arrives a few characters at a time: until it is complete JSON it is not an error, just not ready.
  if (streaming && state.status === 'idle' && !isCompleteJson(raw)) return <span className="writeback-action-pending">Preparing action…</span>
  if (state.status !== 'idle') return <span className="writeback-action-status">{state.message}</span>
  if (!parsed.ok) return <span className="writeback-action-error">{parsed.error}</span>
  return (
    <span className="writeback-action-chip">
      <span className="writeback-action-prompt">{registration.describe?.(parsed.action) ?? `Apply ${parsed.action.action}?`}</span>
      <span className="writeback-action-buttons">
        <button type="button" className="writeback-confirm" onClick={() => run(parsed.action, `Applying ${parsed.action.action}…`)}>Confirm</button>
        <button type="button" className="writeback-cancel" onClick={() => dispatch({ type: 'cancel' })}>Cancel</button>
      </span>
    </span>
  )
}
