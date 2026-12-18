import { vi } from 'vitest'
import { buildDataModel } from '../powerbi/dataModel.js'
import { DEFAULT_SETTINGS, type VisualSettings } from '../powerbi/settings.js'
import { patchVisualState } from '../powerbi/visualState.js'
import { resetOwnFilters } from '../powerbi/writeback.js'

export const SALES_DATAVIEW = {
  metadata: {},
  table: {
    columns: [
      { displayName: 'Region', queryName: 'Sales.Region', roles: { fields: true }, type: { text: true } },
      { displayName: 'Order Date', queryName: 'Sales.Order Date', roles: { fields: true }, type: { dateTime: true } },
      { displayName: 'Revenue', queryName: 'Sum(Sales.Revenue)', isMeasure: true, roles: { fields: true }, type: { numeric: true } },
      { displayName: 'Growth Rate', queryName: 'Growth.Growth Rate', roles: { parameters: true }, type: { numeric: true } },
    ],
    rows: [
      ['West', new Date('2021-01-05'), 10, 0.05],
      ['East', new Date('2021-02-05'), 20, 0.07],
      ['West', new Date('2021-03-05'), 30, 0.1],
    ],
  },
}

export function createFakeHost() {
  const selection = { select: vi.fn(async () => []), clear: vi.fn(async () => []), getSelectionIds: vi.fn(() => [] as unknown[]) }
  const builder = { withTable: vi.fn(() => builder), createSelectionId: vi.fn(() => ({ id: 'sel' })) }
  const host = {
    locale: 'en-US',
    launchUrl: vi.fn(),
    applyJsonFilter: vi.fn(),
    createSelectionManager: () => selection,
    createSelectionIdBuilder: () => builder,
    acquireAADTokenService: {
      acquireAADTokenstatus: vi.fn(async () => 0),
      acquireAADToken: vi.fn(async () => ({ accessToken: 'h.' + btoa(JSON.stringify({ name: 'Ada' })) + '.s' })),
    },
    persistProperties: vi.fn(),
    fetchMoreData: vi.fn(() => true),
  }
  return { host, selection, builder }
}

export function installFakeVisual(settings: Partial<VisualSettings> = {}, dataView: any = SALES_DATAVIEW) {
  const fake = createFakeHost()
  resetOwnFilters()
  patchVisualState({
    host: fake.host,
    selectionManager: fake.selection,
    model: buildDataModel(dataView),
    table: dataView.table,
    settings: { ...DEFAULT_SETTINGS, ...settings },
  })
  return fake
}
