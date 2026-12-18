import { coerceParameterValue, createWritebackExtension, type WritebackRegistration } from '@snowflake-agents-embed/chat-core/writeback'
import { WRITEBACK_KINDS, type WritebackKind } from './adminCeiling.js'
import { authorWritebackKinds, boundControls, type BoundControl } from './context.js'
import type { WorkbookVariable } from '@sigmacomputing/plugin'
import { assumeVariable, debug, getClient, getState, shape, subscribeState, variableId, type ControlSlot } from './state.js'

export interface SigmaAction {
  action: WritebackKind
  [field: string]: unknown
  control?: string
  value?: string
  values?: string[]
  min?: string
  max?: string
}

const CONFIRM_MS = 1500

function normalize(raw: Record<string, unknown>, kind: string): SigmaAction | string {
  if (typeof raw.control !== 'string' || !raw.control.trim()) return 'control must be the name of a workbook control.'
  const out: SigmaAction = { action: kind as WritebackKind, control: raw.control.trim() }
  // Models also emit "value": ["East"] or "values": "East"; read both as the list the control takes.
  const scalarOk = (v: unknown) => v != null && typeof v !== 'object'
  const list = [raw.values, raw.value].find((v) => Array.isArray(v) && v.length) as unknown[] | undefined
  // null keeps its place as "" so [null, 5000] stays an open-min range.
  if (list) out.values = list.filter((v) => v === null || scalarOk(v)).map((v) => (v === null ? '' : String(v)))
  else if (scalarOk(raw.values)) out.values = [String(raw.values)]
  if (scalarOk(raw.value)) out.value = String(raw.value)
  // A range may also arrive as "value": {"min", "max"}, or with from/to or start/end bounds.
  const nested = raw.value && typeof raw.value === 'object' && !Array.isArray(raw.value) ? (raw.value as Record<string, unknown>) : {}
  const min = [raw.min, raw.from, raw.start, nested.min, nested.from, nested.start].find(scalarOk)
  const max = [raw.max, raw.to, raw.end, nested.max, nested.to, nested.end].find(scalarOk)
  if (min !== undefined) out.min = String(min)
  if (max !== undefined) out.max = String(max)
  return out
}

function matchControl(name: string | undefined): BoundControl {
  const controls = boundControls(getState())
  const hit = controls.find((c) => c.name.toLowerCase() === (name ?? '').trim().toLowerCase())
  if (hit) return hit
  // The names stay out of the error (it is echoed into the chat); authors can read them in debug.
  debug('no control named', name, 'available', controls.map((c) => c.name))
  throw new Error(`"${name}" is not a control on this plugin.${controls.length ? '' : ' Add a control in the editor panel first.'}`)
}

function scalar(control: BoundControl, raw: string): unknown {
  const base = control.type.replace(/-(list|range)$/, '')
  const dataType = base === 'number' ? 'float' : base === 'boolean' ? 'bool' : base === 'date' ? 'date' : 'string'
  const v = coerceParameterValue({ name: control.name, dataType }, raw)
  // Sigma parses date controls from YYYY-MM-DD; it silently ignores a full ISO timestamp.
  return v instanceof Date ? v.toISOString().slice(0, 10) : v
}

/** Sigma takes an open range bound as "" (null is refused) and clears a range with ("", ""). */
const OPEN = ''

function valuesFor(control: BoundControl, a: SigmaAction): unknown[] {
  if (control.type.endsWith('-range')) {
    // "values": [min, max] is the other shape models use for a range; an empty string or null is an open bound.
    const pair = a.min === undefined && a.max === undefined && a.values?.length ? a.values : undefined
    const min = pair ? pair[0] || undefined : a.min
    const max = pair ? pair[1] || undefined : a.max
    if (min === undefined && max === undefined) throw new Error(`${control.name} is a range; give min and/or max.`)
    return [min === undefined ? OPEN : scalar(control, min), max === undefined ? OPEN : scalar(control, max)]
  }
  const listed = a.values?.filter((v) => v !== '')
  const raws = listed?.length ? listed : a.value !== undefined ? [a.value] : []
  if (!raws.length) throw new Error(`setControl on ${control.name} needs a value.`)
  if (control.type.endsWith('-list')) return raws.map((r) => scalar(control, r))
  return [scalar(control, raws[0]!)]
}

/** "North, South" for a list; "2023-01-01 to 2023-12-31" (an open bound is "…") for a range. */
function describe(control: BoundControl, values: unknown[]): string {
  const text = values.map((v) => (v === OPEN || v === null ? '…' : String(v)))
  return control.type.endsWith('-range') ? text.join(' to ') : text.join(', ')
}

/** Resolve true if the control's variable update arrives within the window. */
function confirmChange(slot: ControlSlot): Promise<boolean> {
  const before = getState().variables[slot]
  return new Promise((resolve) => {
    const done = (ok: boolean) => { off(); clearTimeout(timer); resolve(ok) }
    const off = subscribeState(() => {
      if (getState().variables[slot] !== before) done(true)
    })
    const timer = setTimeout(() => done(false), CONFIRM_MS)
  })
}

const SET_EVENT = 'wb:plugin:variable:set'
/** unhandledrejection fires in a later task than Sigma's reply message, so that listener outlives stop(). */
export const REJECTION_GRACE_MS = 1000

function reasonText(error: unknown): string {
  if (typeof error === 'string' && error) return error
  const message = (error as { message?: unknown } | null)?.message
  return typeof message === 'string' && message ? message : 'Sigma returned an error.'
}

type Reply = { accepted: true } | { accepted: false; reason: string }

/**
 * The SDK's setVariable drops the promise for Sigma's reply, so read the reply itself (parent
 * frame, set event): no `error` means Sigma accepted the write. A refusal also surfaces as an
 * unhandled rejection; swallow only the one carrying that exact error and leave any other alone.
 */
function captureReply(): { promise: Promise<Reply>; stop: () => void } {
  let reply: unknown
  let resolveReply!: (r: Reply) => void
  const promise = new Promise<Reply>((resolve) => { resolveReply = resolve })
  const onMessage = (e: MessageEvent) => {
    const data = e.data as { type?: unknown; error?: unknown } | null
    if (e.source !== globalThis.parent || data?.type !== SET_EVENT) return
    if (!data.error) {
      resolveReply({ accepted: true })
      return
    }
    reply = data.error
    resolveReply({ accepted: false, reason: reasonText(data.error) })
  }
  const onRejection = (e: PromiseRejectionEvent) => {
    if (reply !== undefined && e.reason === reply) e.preventDefault()
  }
  globalThis.addEventListener?.('message', onMessage as EventListener)
  globalThis.addEventListener?.('unhandledrejection', onRejection as EventListener)
  let stopped = false
  const stop = () => {
    if (stopped) return
    stopped = true
    globalThis.removeEventListener?.('message', onMessage as EventListener)
    setTimeout(() => globalThis.removeEventListener?.('unhandledrejection', onRejection as EventListener), REJECTION_GRACE_MS)
  }
  return { promise, stop }
}

async function write(control: BoundControl, values: unknown[], summary: string): Promise<string> {
  const client = getClient()
  if (!client) throw new Error('Sigma is not connected.')
  const id = variableId(control.slot)
  if (!id) throw new Error(`${control.name} is not linked to a workbook control in the editor panel.`)
  const confirmed = confirmChange(control.slot)
  const replied = captureReply()
  let outcome: Reply | 'echoed' | 'timeout'
  try {
    debug('setVariable', id, values.map(shape))
    client.config.setVariable(id, ...values)
    outcome = await Promise.race([replied.promise, confirmed.then((ok): 'echoed' | 'timeout' => (ok ? 'echoed' : 'timeout'))])
  } finally {
    replied.stop()
  }
  debug('setVariable result', typeof outcome === 'string' ? outcome : outcome.accepted ? 'accepted' : 'refused')
  if (typeof outcome === 'object' && !outcome.accepted) throw new Error(`Sigma refused the change to ${control.name}: ${outcome.reason}`)
  const unconfirmed = `Sent ${control.name} to Sigma, but Sigma did not confirm the change. Check the control.`
  if (outcome === 'echoed' || outcome === 'timeout') return outcome === 'echoed' ? summary : unconfirmed
  // Accepted: wait out the echo. Sigma never sends one after a date-range write, so record what was set.
  if (await confirmed) return summary
  if (!control.type.endsWith('-range')) return unconfirmed
  assumeRange(control, values)
  return summary
}

function assumeRange(control: BoundControl, values: unknown[]): void {
  const bound = (v: unknown) => (v === OPEN ? null : v)
  const v = { name: control.name, defaultValue: { type: control.type, min: bound(values[0]), max: bound(values[1]) } }
  assumeVariable(control.slot, v as unknown as WorkbookVariable)
}

async function setControl(a: SigmaAction): Promise<string> {
  const control = matchControl(a.control)
  const values = valuesFor(control, a)
  return write(control, values, `Set ${control.name} to ${describe(control, values)}.`)
}

async function clearControl(a: SigmaAction): Promise<string> {
  const control = matchControl(a.control)
  // An empty setVariable is a silent no-op on a range control.
  return write(control, control.type.endsWith('-range') ? [OPEN, OPEN] : [], `Cleared ${control.name}.`)
}

const EXECUTORS: Record<WritebackKind, (a: SigmaAction) => Promise<string>> = { setControl, clearControl }

export const sigmaRegistration: WritebackRegistration<SigmaAction> = {
  fenceLanguage: 'sigma-action',
  kinds: WRITEBACK_KINDS,
  normalize,
  execute: (a) => EXECUTORS[a.action](a),
  authorKinds: () => authorWritebackKinds(getState()),
  autoApplyKinds: [...WRITEBACK_KINDS],
  promptBeforeAuto: () => false,
}

export const renderSigmaExtension = createWritebackExtension([sigmaRegistration as WritebackRegistration])
