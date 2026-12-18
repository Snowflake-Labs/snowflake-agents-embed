/**
 * Browser-side fake of a Sigma workbook for the harness. Installed with
 * page.addInitScript(installFakeSigma, seed), so it is self-contained: no imports, no closures.
 *
 * It speaks the real @sigmacomputing/plugin postMessage protocol (SDK 1.3.2). The SPA is loaded at
 * top level and window.parent is replaced by an in-process host: the SDK posts to window.parent and
 * listens for `message` events on window, so the fake answers each request with a `message` event of
 * the same type (the SDK resolves its one-shot listener on that type) and pushes updates the same way.
 * State and every write call are exposed on window.__fakeSigma for specs to drive and assert.
 */

export interface FakeColumn { id: string; name: string; columnType: string }

export interface FakeVariable {
  name: string
  /** Sigma control type: text, text-list, number, number-range, date, date-range, boolean. */
  type: string
  value: unknown
}

export interface FakeSeed {
  sigmaEnv: string
  /** The plugin's editor-panel config (source, columns, controlN, agent, notes, includeData, maxRows, writeback). */
  config: Record<string, unknown>
  columns: FakeColumn[]
  /** Columnar rows keyed by column id, as Sigma delivers them. */
  data: Record<string, unknown[]>
  /** Workbook controls keyed by plugin variable slot (control1..control6). */
  variables: Record<string, FakeVariable>
}

export interface FakeCall {
  method: string
  args: unknown[]
}

export const DEFAULT_SEED: FakeSeed = {
  sigmaEnv: 'production',
  config: {
    source: 'e2e-source',
    columns: [],
    control1: 'region',
    control2: 'min-sales',
    control3: 'order-date',
    writeback: true,
    includeData: true,
    maxRows: '25',
    notes: '',
  },
  columns: [
    { id: 'col-region', name: 'Region', columnType: 'text' },
    { id: 'col-category', name: 'Category', columnType: 'text' },
    { id: 'col-order-date', name: 'Order Date', columnType: 'datetime' },
    { id: 'col-sales', name: 'Sales', columnType: 'number' },
  ],
  data: {
    'col-region': ['West', 'East', 'Central', 'South'],
    'col-category': ['Technology', 'Furniture', 'Office Supplies', 'Technology'],
    'col-order-date': [1704067200000, 1706745600000, 1709251200000, 1711929600000],
    'col-sales': [725458, 678781, 501239, 391722],
  },
  variables: {
    control1: { name: 'Region', type: 'text-list', value: ['West', 'East'] },
    control2: { name: 'Min Sales', type: 'number', value: 1000 },
    control3: { name: 'Order Date', type: 'date-range', value: { min: '2024-01-01', max: '2024-12-31' } },
  },
}

/** Runs in the page. Keep it free of imports and outer references. */
export function installFakeSigma(seed: FakeSeed): void {
  const w = globalThis as any
  const calls: FakeCall[] = []
  const state = JSON.parse(JSON.stringify(seed)) as FakeSeed
  const config: Record<string, unknown> = { ...state.config }
  const subscribed = { columns: false, data: false }
  const wbOrigin = location.origin

  // Like Sigma: a range arrives as `defaultValue: { type, min, max }`, everything else as `{ type, value }`.
  const toVariable = (v: FakeVariable) => {
    if (!v.type.endsWith('-range')) return { name: v.name, defaultValue: { type: v.type, value: v.value } }
    const r = (v.value ?? {}) as { min?: unknown; max?: unknown }
    return { name: v.name, defaultValue: { type: v.type, min: r.min ?? null, max: r.max ?? null } }
  }
  const variablePayload = () => {
    const out: Record<string, unknown> = {}
    // Sigma keys variable updates by the bound control's ID (the option's value), not the option name.
    for (const [slot, v] of Object.entries(state.variables)) {
      const id = config[slot]
      if (typeof id === 'string' && id) out[id] = toVariable(v)
    }
    return out
  }
  const columnsPayload = () => Object.fromEntries(state.columns.map((c) => [c.id, c]))

  const reply = (type: string, result?: unknown, error?: unknown) => {
    setTimeout(() => {
      w.dispatchEvent(new MessageEvent('message', { data: { type, result, error }, origin: wbOrigin }))
    }, 0)
  }
  const pushVariables = () => reply('wb:plugin:variable:update', variablePayload())
  const pushColumns = () => { if (subscribed.columns) reply(`wb:plugin:element:${config.source}:columns`, columnsPayload()) }
  const pushData = () => { if (subscribed.data) reply(`wb:plugin:element:${config.source}:data`, state.data) }

  const record = (method: string, args: unknown[]) => { calls.push({ method, args }) }

  const handlers: Record<string, (args: unknown[]) => unknown> = {
    'wb:plugin:init': () => {
      setTimeout(pushVariables, 30)
      return { id: 'e2e-plugin', wbOrigin, sigmaEnv: state.sigmaEnv, config: { ...config } }
    },
    'wb:plugin:config:inspector': (args) => { record('configureEditorPanel', args); return undefined },
    'wb:plugin:config:loading-state': (args) => { record('setLoadingState', args); return undefined },
    'wb:plugin:config:update': (args) => {
      record('config.set', args)
      Object.assign(config, args[0] as Record<string, unknown>)
      // The SDK merges the pushed object into its pluginConfig, so the new config goes under `config`.
      setTimeout(() => { reply('wb:plugin:config:update', { config: { ...config } }); pushVariables() }, 0)
      return undefined
    },
    'wb:plugin:element:columns:get': (args) => {
      if (args[0] !== config.source) throw new Error('No such element')
      return columnsPayload()
    },
    'wb:plugin:element:subscribe:columns': () => { subscribed.columns = true; setTimeout(pushColumns, 5); return undefined },
    'wb:plugin:element:subscribe:data': () => { subscribed.data = true; setTimeout(pushData, 5); return undefined },
    'wb:plugin:element:unsubscribe:columns': () => { subscribed.columns = false; return undefined },
    'wb:plugin:element:unsubscribe:data': () => { subscribed.data = false; return undefined },
    'wb:plugin:element:fetch-more': () => undefined,
    'wb:plugin:style:get': () => ({}),
    'wb:plugin:focus': () => undefined,
    'wb:plugin:variable:set': (args) => {
      const [id, ...values] = args as [string, ...unknown[]]
      record('setVariable', [id, ...values])
      const slot = Object.keys(state.variables).find((k) => config[k] === id)
      const v = slot ? state.variables[slot] : undefined
      if (!v) throw new Error(`Control variable name: ${id} not found`)
      if (values.length === 0) v.value = v.type.endsWith('-list') ? [] : v.type.endsWith('-range') ? { min: null, max: null } : ''
      else if (v.type.endsWith('-range')) v.value = { min: values[0] === '' ? null : values[0] ?? null, max: values[1] === '' ? null : values[1] ?? null }
      else if (v.type.endsWith('-list')) v.value = [...values]
      else v.value = values[0]
      if (!w.__fakeSigma.dropVariableEcho) setTimeout(pushVariables, 10)
      return undefined
    },
    'wb:plugin:selection:set': (args) => { record('setInteraction', args); return undefined },
    'wb:plugin:action-trigger:invoke': (args) => { record('triggerAction', args); return undefined },
    'wb:plugin:url-parameter:set': (args) => { record('setUrlParameter', args); return undefined },
  }

  const fakeParent = {
    postMessage(msg: { type: string; args?: unknown[] }) {
      const handler = handlers[msg.type]
      if (!handler) { reply(msg.type, undefined, `fakeSigma: unhandled ${msg.type}`); return }
      try {
        reply(msg.type, handler(msg.args ?? []))
      } catch (err) {
        reply(msg.type, undefined, String((err as Error).message ?? err))
      }
    },
  }
  Object.defineProperty(w, 'parent', { value: fakeParent, configurable: true })

  w.__fakeSigma = {
    calls,
    state,
    config,
    /** When true, variable:set changes the control but Sigma never echoes it (exercises the unconfirmed path). */
    dropVariableEcho: false,
    variable(slot: string) { return state.variables[slot] },
    /** Simulate the viewer changing a workbook control (pushes a variable update). */
    userSetControl(slot: string, value: unknown) {
      const v = state.variables[slot]
      if (!v) throw new Error(`no control ${slot}`)
      v.value = value
      pushVariables()
    },
    /** Simulate the author changing editor-panel config (pushes a config update). */
    setConfig(partial: Record<string, unknown>) {
      Object.assign(config, partial)
      reply('wb:plugin:config:update', { config: { ...config } })
      pushVariables()
    },
    setData(data: Record<string, unknown[]>) {
      state.data = data
      pushData()
    },
  }
}
