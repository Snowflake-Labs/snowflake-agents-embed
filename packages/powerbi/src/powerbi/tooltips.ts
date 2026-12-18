import { displayValue } from './dataModel.js'
import { getVisualState } from './visualState.js'

export interface TooltipRequest {
  rowIndex: number
  x: number
  y: number
}

function rowItems(rowIndex: number) {
  const { model } = getVisualState()
  const row = model.rows[rowIndex]
  if (!row) return null
  return model.columns.map((c) => ({ displayName: c.name, value: displayValue(row[c.index]) }))
}

function selectionIdFor(rowIndex: number): unknown | undefined {
  const st = getVisualState()
  return st.host?.createSelectionIdBuilder?.().withTable(st.table, rowIndex).createSelectionId()
}

/** Show the native Power BI tooltip for a result row. Returns false when unavailable. */
export function showRowTooltip(req: TooltipRequest): boolean {
  const svc = getVisualState().host?.tooltipService
  const dataItems = rowItems(req.rowIndex)
  if (!svc || !dataItems) return false
  svc.show({ coordinates: [req.x, req.y], isTouchEvent: false, dataItems, identities: [selectionIdFor(req.rowIndex)].filter(Boolean) })
  return true
}

export function hideTooltip(immediately = true): void {
  getVisualState().host?.tooltipService?.hide({ immediately, isTouchEvent: false })
}

/** Open the Power BI context menu (which carries Drillthrough) for a result row. */
export function showDrillthrough(req: TooltipRequest): boolean {
  const st = getVisualState()
  const id = selectionIdFor(req.rowIndex)
  if (!id || !st.selectionManager?.showContextMenu) return false
  st.selectionManager.showContextMenu(id, { x: req.x, y: req.y })
  return true
}
