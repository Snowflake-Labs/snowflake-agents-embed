import type { PluginInstance, WorkbookElementColumn, WorkbookVariable } from '@sigmacomputing/plugin'

type Listener<T> = (value: T) => void

export interface FakeSigma {
  client: PluginInstance
  setConfig(next: Record<string, unknown>): void
  setColumns(cols: WorkbookElementColumn[]): void
  setData(data: Record<string, unknown[]>): void
  setVariableValue(slot: string, variable: WorkbookVariable): void
  /** When false, `setVariable` is recorded but never echoed back (an unconfirmed write). */
  echoVariables: boolean
  /** `slot` is the plugin option the control is bound to; `id` is what the SDK received (the bound control's ID). */
  setVariableCalls: Array<{ slot: string; id: string; values: unknown[] }>
  /** Element IDs the SDK was called with; Sigma rejects any that is not the bound `config.source`. */
  elementIds: string[]
  panel: unknown[]
  listenerCount(): number
}

/** Mirrors Sigma's delivery: a range is `defaultValue: { type, min, max }`, everything else `{ type, value }`. */
export function variable(name: string, type: string, value: unknown): WorkbookVariable {
  if (type.endsWith('-range')) {
    const r = (value ?? {}) as { min?: unknown; max?: unknown }
    return { name, defaultValue: { type, min: r.min ?? null, max: r.max ?? null } } as unknown as WorkbookVariable
  }
  return { name, defaultValue: { type, value } } as unknown as WorkbookVariable
}

const OPEN_BOUND = (v: unknown) => (v === '' || v === undefined ? null : v)

export function column(id: string, name: string, columnType = 'text'): WorkbookElementColumn {
  return { id, name, columnType } as WorkbookElementColumn
}

/** A stand-in for the SDK's `client`, driven by the test the way Sigma's postMessage bridge would. */
export function createFakeSigma(initial: { env?: string; config?: Record<string, unknown> } = {}): FakeSigma {
  let config: Record<string, unknown> = initial.config ?? {}
  let columns: WorkbookElementColumn[] = []
  const configListeners = new Set<Listener<unknown>>()
  const colListeners = new Set<Listener<Record<string, WorkbookElementColumn>>>()
  const dataListeners = new Set<Listener<Record<string, unknown[]>>>()
  const varListeners = new Map<string, Set<Listener<WorkbookVariable>>>()
  const variables = new Map<string, WorkbookVariable>()

  const idOf = (slot: string) => (typeof config[slot] === 'string' ? (config[slot] as string) : slot)
  const slotOf = (id: string) => Object.keys(config).find((k) => config[k] === id) ?? id

  const colMap = () => Object.fromEntries(columns.map((c) => [c.id, c]))

  const fake: FakeSigma = {
    client: undefined as unknown as PluginInstance,
    echoVariables: true,
    setVariableCalls: [],
    elementIds: [],
    panel: [],
    setConfig(next) {
      config = next
      configListeners.forEach((fn) => fn(config))
    },
    setColumns(cols) {
      columns = cols
      colListeners.forEach((fn) => fn(colMap()))
    },
    setData(data) {
      dataListeners.forEach((fn) => fn(data))
    },
    setVariableValue(slot, v) {
      const id = idOf(slot)
      variables.set(id, v)
      varListeners.get(id)?.forEach((fn) => fn(v))
    },
    listenerCount: () =>
      configListeners.size + colListeners.size + dataListeners.size +
      [...varListeners.values()].reduce((n, s) => n + s.size, 0),
  }

  const sub = <T>(set: Set<Listener<T>>, fn: Listener<T>) => {
    set.add(fn)
    return () => { set.delete(fn) }
  }

  fake.client = {
    sigmaEnv: initial.env ?? 'viewer',
    config: {
      get: () => config,
      set: (partial: Record<string, unknown>) => { config = { ...config, ...partial } },
      subscribe: (fn: Listener<unknown>) => sub(configListeners, fn),
      configureEditorPanel: (options: unknown[]) => { fake.panel = options },
      // Like Sigma, variables are keyed by the bound control's ID (the option's value), never the option name.
      getVariable: (id: string) => variables.get(id),
      setVariable: (id: string, ...values: unknown[]) => {
        fake.setVariableCalls.push({ slot: slotOf(id), id, values })
        const cur = variables.get(id)
        if (!fake.echoVariables || !cur) return
        const type = String((cur.defaultValue as { type?: unknown }).type ?? 'text')
        const next = type.endsWith('-range')
          ? variable(cur.name, type, { min: OPEN_BOUND(values[0]), max: OPEN_BOUND(values[1]) })
          : ({ ...cur, defaultValue: { ...cur.defaultValue, value: values.length > 1 ? values : values[0] } } as WorkbookVariable)
        variables.set(id, next)
        varListeners.get(id)?.forEach((fn) => fn(next))
      },
      subscribeToWorkbookVariable: (id: string, fn: Listener<WorkbookVariable>) => {
        if (!varListeners.has(id)) varListeners.set(id, new Set())
        return sub(varListeners.get(id)!, fn)
      },
      setLoadingState: () => {},
    },
    elements: {
      getElementColumns: async (id: string) => {
        fake.elementIds.push(id)
        if (id !== config.source) throw new Error('No such element')
        return colMap()
      },
      subscribeToElementColumns: (id: string, fn: Listener<Record<string, WorkbookElementColumn>>) => {
        fake.elementIds.push(id)
        return sub(colListeners, fn)
      },
      subscribeToElementData: (id: string, fn: Listener<Record<string, unknown[]>>) => {
        fake.elementIds.push(id)
        return sub(dataListeners, fn)
      },
    },
  } as unknown as PluginInstance

  return fake
}
