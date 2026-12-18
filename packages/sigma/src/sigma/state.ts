import type { PluginInstance, WorkbookElementColumn, WorkbookVariable } from '@sigmacomputing/plugin'

export const CONTROL_SLOTS = ['control1', 'control2', 'control3', 'control4', 'control5', 'control6'] as const
export type ControlSlot = (typeof CONTROL_SLOTS)[number]

/** The workbook control ID the author bound to a slot; Sigma keys variables by it, not by the slot name. */
export function variableId(slot: ControlSlot, state: SigmaState = getState()): string | undefined {
  const v = state.config[slot]
  return typeof v === 'string' && v ? v : undefined
}

export function controlLabelKey(slot: ControlSlot): string {
  return `${slot}Label`
}

export interface SigmaConfig {
  source?: string
  columns?: string[]
  agent?: string
  includeData?: boolean
  maxRows?: string
  writeback?: boolean
  notes?: string
  [slot: string]: unknown
}

export interface SigmaState {
  env: string | undefined
  config: SigmaConfig
  columns: WorkbookElementColumn[]
  /** Columnar rows keyed by column id, as Sigma delivers them. */
  data: Record<string, unknown[]>
  variables: Partial<Record<ControlSlot, WorkbookVariable>>
}

/**
 * Opt-in diagnostics (localStorage.sigmaDebug = '1'). Callers pass IDs and shapes only, never
 * control values, workbook rows or the raw config: the console is readable by any extension.
 */
export function debug(...args: unknown[]): void {
  try {
    if (globalThis.localStorage?.getItem('sigmaDebug') === '1') console.debug('[sigma]', ...args)
  } catch { /* storage unavailable in a sandboxed iframe */ }
}

/** A loggable description of a value: its type and, for arrays, its length. */
export function shape(v: unknown): string {
  if (Array.isArray(v)) return `array(${v.length})`
  return v === null ? 'null' : typeof v
}

/**
 * A variable's current value. Sigma delivers a range as `defaultValue: { type, min, max }` with no
 * `value` field; every other control type carries `defaultValue.value`.
 */
export function variableValue(v: WorkbookVariable | undefined): unknown {
  const dv = (v as { defaultValue?: { value?: unknown; min?: unknown; max?: unknown } } | undefined)?.defaultValue
  if (!dv) return undefined
  if ('value' in dv) return dv.value
  if ('min' in dv || 'max' in dv) return { min: dv.min ?? null, max: dv.max ?? null }
  return undefined
}

function variableShape(v: WorkbookVariable | undefined): string {
  if (!v) return 'none'
  const type = (v as { defaultValue?: { type?: unknown } }).defaultValue?.type
  const value = variableValue(v)
  const r = value as { min?: unknown; max?: unknown } | undefined
  const isRange = r !== null && typeof r === 'object' && !Array.isArray(r) && ('min' in r || 'max' in r)
  return `${String(type ?? 'unknown')}:${isRange ? `range(${shape(r.min)},${shape(r.max)})` : shape(value)}`
}

const EMPTY: SigmaState = { env: undefined, config: {}, columns: [], data: {}, variables: {} }

let client: PluginInstance | undefined
let state: SigmaState = EMPTY
const listeners = new Set<() => void>()

export function getState(): SigmaState {
  return state
}

export function getClient(): PluginInstance | undefined {
  return client
}

export function subscribeState(fn: () => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

function patch(next: Partial<SigmaState>): void {
  state = { ...state, ...next, env: client?.sigmaEnv ?? state.env }
  listeners.forEach((fn) => fn())
}

/**
 * Record a value Sigma accepted but did not echo (it never sends an update after a date-range
 * write). Sigma's next real update for the slot replaces it.
 */
export function assumeVariable(slot: ControlSlot, v: WorkbookVariable): void {
  if (!client) return
  patch({ variables: { ...state.variables, [slot]: v } })
}

/**
 * Wire the plugin client into the state store. The client is injected (never imported here) so
 * the SDK's import-time handshake stays in main.tsx and tests drive a fake. Returns a teardown.
 */
export function startBridge(c: PluginInstance): () => void {
  client = c
  state = { ...EMPTY, env: c.sigmaEnv }
  let dataOff: (() => void) | undefined
  let colsOff: (() => void) | undefined
  const varOff = new Map<ControlSlot, () => void>()
  let hasSource = false
  let lastConfig: SigmaConfig = {}
  let torn = false

  const bindSource = (hasNow: boolean) => {
    dataOff?.()
    colsOff?.()
    dataOff = colsOff = undefined
    hasSource = hasNow
    if (!hasNow) {
      patch({ columns: [], data: {} })
      return
    }
    const id = state.config.source as string
    debug('bind source id', id)
    void c.elements.getElementColumns(id).then((cols) => {
      if (!torn && hasSource && state.config.source === id) patch({ columns: Object.values(cols ?? {}) })
    }).catch(() => {})
    colsOff = c.elements.subscribeToElementColumns(id, (cols) => {
      patch({ columns: Object.values(cols ?? {}) })
    })
    dataOff = c.elements.subscribeToElementData(id, (rows) => {
      patch({ data: rows ?? {} })
    })
  }

  const bindVariable = (slot: ControlSlot, bound: boolean) => {
    varOff.get(slot)?.()
    varOff.delete(slot)
    if (!bound) {
      const { [slot]: _gone, ...rest } = state.variables
      patch({ variables: rest })
      return
    }
    const id = variableId(slot)
    if (!id) return
    const current = c.config.getVariable(id)
    debug('bind variable', slot, 'id', id, 'initial', variableShape(current))
    if (current) patch({ variables: { ...state.variables, [slot]: current } })
    varOff.set(slot, c.config.subscribeToWorkbookVariable(id, (v) => {
      debug('variable update', slot, id, variableShape(v))
      patch({ variables: { ...state.variables, [slot]: v } })
    }))
  }

  const onConfig = (raw: unknown) => {
    const next = (raw ?? {}) as SigmaConfig
    const prev = lastConfig
    lastConfig = next
    debug('config keys', Object.keys(next))
    patch({ config: next })
    if (next.source !== prev.source || hasSource !== Boolean(next.source)) bindSource(Boolean(next.source))
    for (const slot of CONTROL_SLOTS) {
      if (next[slot] !== prev[slot] || (Boolean(next[slot]) && !varOff.has(slot))) bindVariable(slot, Boolean(next[slot]))
    }
  }

  const configOff = c.config.subscribe(onConfig)
  onConfig(c.config.get())

  return () => {
    torn = true
    configOff()
    dataOff?.()
    colsOff?.()
    varOff.forEach((off) => off())
    varOff.clear()
    client = undefined
    state = EMPTY
    listeners.clear()
  }
}
