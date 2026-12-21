import { getCachedCeiling } from '@snowflake-agents-embed/chat-core/writeback'

export const WRITEBACK_KINDS = ['applyFilter', 'clearFilter', 'selectMarks', 'changeParameter', 'openUrl'] as const
export type WritebackKind = (typeof WRITEBACK_KINDS)[number]

export interface VisualSettings {
  agentFqn: string
  includeSchema: boolean
  includeFilters: boolean
  includeSelection: boolean
  includeReportContext: boolean
  savedThreadId?: number
  includeSummaryData: boolean
  maxSummaryRows: number
  maxSummaryBytes: number
  customNotes: string
  writeback: Record<WritebackKind, boolean>
  promptApplyFilter: boolean
}

export const DEFAULT_SETTINGS: VisualSettings = {
  agentFqn: '',
  includeSchema: true,
  includeFilters: true,
  includeSelection: true,
  includeReportContext: false,
  includeSummaryData: false,
  maxSummaryRows: 100,
  maxSummaryBytes: 16_384,
  customNotes: '',
  writeback: { applyFilter: true, clearFilter: true, selectMarks: true, changeParameter: true, openUrl: true },
  promptApplyFilter: false,
}

function obj(objects: any, name: string): Record<string, unknown> {
  const o = objects?.[name]
  return o && typeof o === 'object' ? o : {}
}

function bool(v: unknown, d: boolean): boolean {
  return typeof v === 'boolean' ? v : d
}

/** Read the persisted format-pane values (`dataView.metadata.objects`) over the defaults. */
export function readSettings(objects: unknown): VisualSettings {
  const agent = obj(objects, 'agent')
  const ctx = obj(objects, 'context')
  const wb = obj(objects, 'writeback')
  const state = obj(objects, 'state')
  const tid = Number(state.threadId)
  const rows = Number(ctx.maxSummaryRows)
  const d = DEFAULT_SETTINGS
  return {
    agentFqn: typeof agent.agentFqn === 'string' ? agent.agentFqn.trim() : d.agentFqn,
    includeSchema: bool(ctx.includeSchema, d.includeSchema),
    includeFilters: bool(ctx.includeFilters, d.includeFilters),
    includeSelection: bool(ctx.includeSelection, d.includeSelection),
    includeReportContext: bool(ctx.includeReportContext, d.includeReportContext),
    savedThreadId: Number.isInteger(tid) && tid > 0 ? tid : undefined,
    includeSummaryData: bool(ctx.includeSummaryData, d.includeSummaryData),
    maxSummaryRows: Number.isFinite(rows) && rows > 0 ? Math.trunc(rows) : d.maxSummaryRows,
    maxSummaryBytes: d.maxSummaryBytes,
    customNotes: typeof ctx.customNotes === 'string' ? ctx.customNotes : d.customNotes,
    writeback: {
      applyFilter: bool(wb.applyFilter, d.writeback.applyFilter),
      clearFilter: bool(wb.applyFilter, d.writeback.clearFilter),
      selectMarks: bool(wb.selectMarks, d.writeback.selectMarks),
      changeParameter: bool(wb.changeParameter, d.writeback.changeParameter),
      openUrl: bool(wb.openUrl, d.writeback.openUrl),
    },
    promptApplyFilter: bool(wb.promptApplyFilter, d.promptApplyFilter),
  }
}

/** Author settings clamped by the live admin ceiling. */
export function effectiveSettings(s: VisualSettings): VisualSettings {
  const c = getCachedCeiling()
  return {
    ...s,
    includeSummaryData: s.includeSummaryData && c.allowSummaryData,
    includeReportContext: s.includeReportContext && c.allowSummaryData,
    maxSummaryRows: Math.min(s.maxSummaryRows, c.maxSummaryRows),
  }
}

/** Kinds the author enabled; the admin ceiling is enforced separately by the chip. */
export function authorKinds(s: VisualSettings): WritebackKind[] {
  return WRITEBACK_KINDS.filter((k) => s.writeback[k])
}

/** Kinds offered to the agent: the author's, within the live admin ceiling, so the prompt never offers a refused kind. */
export function promptKinds(s: VisualSettings): WritebackKind[] {
  const c = getCachedCeiling()
  return c.allowWriteback ? authorKinds(s).filter((k) => c.writebackKinds.includes(k)) : []
}
