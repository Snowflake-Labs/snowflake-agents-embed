/** A small fake of the Tableau Extensions API for unit tests. */

export function fakeWorksheet(name: string, opts: {
  filters?: unknown[]
  marks?: unknown
  summary?: { columns: string[]; rows: string[][] }
} = {}) {
  return {
    name,
    getFiltersAsync: async () => opts.filters ?? [],
    getSelectedMarksAsync: async () => opts.marks ?? { data: [] },
    getSummaryDataReaderAsync: async () => ({
      getPageAsync: async () => ({
        columns: (opts.summary?.columns ?? []).map((fieldName) => ({ fieldName })),
        data: (opts.summary?.rows ?? []).map((row) => row.map((value) => ({ value, formattedValue: value }))),
      }),
      releaseAsync: async () => {},
    }),
    applyFilterAsync: async () => {},
    clearFilterAsync: async () => {},
    selectMarksByValueAsync: async () => {},
    addEventListener: () => () => {},
  }
}

export function installFakeTableau(dashboard: unknown): void {
  ;(globalThis as any).tableau = {
    FilterType: { Categorical: 'categorical', Range: 'range' },
    TableauEventType: {
      FilterChanged: 'filter-changed',
      ParameterChanged: 'parameter-changed',
      MarkSelectionChanged: 'mark-selection-changed',
    },
    extensions: {
      dashboardContent: { dashboard },
      settings: {
        get: () => undefined,
        set: () => {},
        saveAsync: async () => {},
      },
      initializeAsync: async () => {},
      initializeDialogAsync: async () => {},
      ui: { closeDialog: () => {}, displayDialogAsync: async () => 'saved' },
    },
  }
}
