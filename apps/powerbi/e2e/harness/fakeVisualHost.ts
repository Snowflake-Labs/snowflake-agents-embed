/**
 * A fake Power BI visual host: the slice of powerbi-visuals-api IVisualHost the visual uses (locale, colorPalette,
 * eventService, applyJsonFilter, persistProperties, launchUrl, createSelectionManager, createSelectionIdBuilder,
 * acquireAADTokenService, tooltipService, fetchMoreData). It runs inside the sandboxed visual iframe, after the
 * production visual.js has registered its plugin on window[GUID], creates the visual and pushes data view updates.
 * Every host call is recorded on window.__hostCalls (JSON-cloned, so Dates read as ISO strings).
 */
export const VISUAL_GUID = 'SnowflakeAgentsPbi3C91D7'

export interface FakeColumn {
  displayName: string
  queryName: string
  roles: Record<string, boolean>
  type: Record<string, boolean>
  isMeasure?: boolean
}

export interface FakeDataView {
  columns: FakeColumn[]
  /** dateTime columns take YYYY-MM-DD strings; the host turns them into Dates like Power BI does. */
  rows: unknown[][]
  /** dataView.metadata.objects: the persisted format-pane values (agent, context, writeback, state). */
  objects: Record<string, Record<string, unknown>>
}

export interface FakeHostConfig {
  dataView: FakeDataView
  jsonFilters: unknown[]
  locale: string
  viewport: { width: number; height: number }
  /** acquireAADTokenstatus() result: 0 allowed, 1 not granted, 2 not supported, 3 disabled by the admin. */
  aadStatus: number
  /** acquireAADToken() access token. */
  aadToken: string
}

export interface HostCall { method: string; args: unknown[] }

/** The e2e report's Sales table: two fields, a measure and a what-if parameter (same shape as the unit-test fake). */
export const SALES_DATAVIEW: FakeDataView = {
  columns: [
    { displayName: 'Region', queryName: 'Sales.Region', roles: { fields: true }, type: { text: true } },
    { displayName: 'Order Date', queryName: 'Sales.Order Date', roles: { fields: true }, type: { dateTime: true } },
    { displayName: 'Revenue', queryName: 'Sum(Sales.Revenue)', isMeasure: true, roles: { fields: true }, type: { numeric: true } },
    { displayName: 'Growth Rate', queryName: 'Growth.Growth Rate', roles: { parameters: true }, type: { numeric: true } },
  ],
  rows: [
    ['West', '2021-01-05', 10, 0.05],
    ['East', '2021-02-05', 20, 0.07],
    ['West', '2021-03-05', 30, 0.1],
  ],
  objects: {},
}

/** An unsigned JWT-shaped token whose payload names the user; the edge mock accepts only this value. */
export const AAD_TOKEN = `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify({ name: 'Ada Analyst', upn: 'ada@example.com' })).toString('base64url')}.c2ln`

export const DEFAULT_HOST: FakeHostConfig = {
  dataView: SALES_DATAVIEW,
  jsonFilters: [],
  locale: 'en-US',
  viewport: { width: 520, height: 820 },
  aadStatus: 0,
  aadToken: AAD_TOKEN,
}

/** Runs inside the visual iframe (serialized with toString). Reads window.__cfg; exposes __update and __select. */
export function hostScript(): void {
  const w = window as any
  const cfg = w.__cfg as FakeHostConfig
  const calls: HostCall[] = []
  w.__hostCalls = calls
  const rec = (method: string, ...args: unknown[]) => {
    let cloned: unknown[]
    try { cloned = JSON.parse(JSON.stringify(args)) } catch { cloned = args.map(String) }
    calls.push({ method, args: cloned })
  }

  let objects: Record<string, Record<string, unknown>> = JSON.parse(JSON.stringify(cfg.dataView.objects ?? {}))
  let jsonFilters = cfg.jsonFilters ?? []
  let rows = cfg.dataView.rows
  let viewport = cfg.viewport
  let selected: unknown[] = []
  const onSelect: Array<(ids: unknown[]) => void> = []

  const dataView = () => {
    const dateCols = cfg.dataView.columns.map((c) => !!c.type.dateTime)
    return {
      metadata: { columns: cfg.dataView.columns, objects },
      table: {
        columns: cfg.dataView.columns,
        rows: rows.map((r) => r.map((v, i) => (dateCols[i] && typeof v === 'string' ? new Date(`${v}T00:00:00Z`) : v))),
      },
    }
  }

  const selectionManager = {
    select: async (ids: unknown, multi?: boolean) => {
      rec('select', ids, multi ?? false)
      selected = Array.isArray(ids) ? ids : [ids]
      return selected
    },
    clear: async () => { rec('clearSelection'); selected = []; return [] },
    getSelectionIds: () => selected,
    showContextMenu: (id: unknown, point: unknown) => rec('showContextMenu', id, point),
    registerOnSelectCallback: (cb: (ids: unknown[]) => void) => { onSelect.push(cb) },
  }

  let visual: any
  const update = (type = 2) => visual.update({ type, viewMode: 0, viewport, jsonFilters, dataViews: [dataView()] })

  const host = {
    locale: cfg.locale,
    colorPalette: { isHighContrast: false, foreground: { value: '#252423' }, background: { value: '#ffffff' } },
    eventService: {
      renderingStarted: () => {},
      renderingFinished: () => {},
      renderingFailed: (_o: unknown, reason?: string) => rec('renderingFailed', reason ?? ''),
    },
    launchUrl: (url: string) => rec('launchUrl', url),
    applyJsonFilter: (filter: unknown, objectName: string, propertyName: string, action: number) =>
      rec('applyJsonFilter', filter, objectName, propertyName, action),
    // Power BI merges the change into dataView.metadata.objects and calls update() again.
    persistProperties: (changes: { merge?: Array<{ objectName: string; properties: Record<string, unknown> }> }) => {
      rec('persistProperties', changes)
      for (const m of changes.merge ?? []) objects = { ...objects, [m.objectName]: { ...objects[m.objectName], ...m.properties } }
      setTimeout(() => update(), 0)
    },
    createSelectionManager: () => selectionManager,
    createSelectionIdBuilder: () => {
      let row = -1
      const b = { withTable: (_t: unknown, i: number) => { row = i; return b }, createSelectionId: () => ({ row }) }
      return b
    },
    acquireAADTokenService: {
      acquireAADTokenstatus: async () => { rec('acquireAADTokenstatus'); return cfg.aadStatus },
      acquireAADToken: async () => { rec('acquireAADToken'); return { accessToken: cfg.aadToken } },
    },
    tooltipService: { show: (o: unknown) => rec('tooltipShow', o), hide: (o: unknown) => rec('tooltipHide', o) },
    fetchMoreData: () => { rec('fetchMoreData'); return false },
  }

  const plugin = w[w.__guid]?.default
  if (!plugin) throw new Error('visual.js did not register its plugin')
  visual = plugin.create({ host, element: document.getElementById('visual') })
  w.__visual = visual
  update()

  /** A data view update from the report: new filters from other visuals, rows, settings or size. */
  w.__update = (patch: { jsonFilters?: unknown[]; rows?: unknown[][]; objects?: Record<string, Record<string, unknown>>; viewport?: { width: number; height: number } }) => {
    if (patch.jsonFilters) jsonFilters = patch.jsonFilters
    if (patch.rows) rows = patch.rows
    if (patch.objects) objects = { ...objects, ...patch.objects }
    if (patch.viewport) viewport = patch.viewport
    update()
  }
  /** The report selects `n` data points on this visual (a bookmark or cross-highlight restores a selection). */
  w.__select = (n: number) => {
    selected = Array.from({ length: n }, (_v, i) => ({ row: i }))
    onSelect.forEach((cb) => cb(selected))
  }
}

/** The script served as host.js: the config, the plugin key and the serialized host. */
export function hostJs(cfg: FakeHostConfig): string {
  return `window.__cfg = ${JSON.stringify(cfg)};\nwindow.__guid = ${JSON.stringify(VISUAL_GUID)};\n(${hostScript.toString()})()\n`
}
