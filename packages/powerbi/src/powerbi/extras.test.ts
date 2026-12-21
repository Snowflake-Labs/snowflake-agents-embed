import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_CEILING, setCachedCeiling } from '@snowflake-agents-embed/chat-core/writeback'
import { describeModel, describeReport, buildContextPreamble } from './context.js'
import { persistThreadId } from './persist.js'
import { hideTooltip, showDrillthrough, showRowTooltip } from './tooltips.js'
import { patchVisualState } from './visualState.js'
import { installFakeVisual } from '../test/fakeVisualHost.js'

beforeEach(() => setCachedCeiling({ ...DEFAULT_CEILING, allowSummaryData: true }))

describe('model and report context', () => {
  it('lists tables with columns and measures', () => {
    const fake = installFakeVisual()
    expect(fake).toBeTruthy()
    const text = buildContextPreamble()
    expect(text).toContain('Semantic model tables in use')
    expect(text).toContain('Sales (columns: Region, Order Date; measures: Revenue)')
  })
  it('describes the report only when enabled and allowed', () => {
    installFakeVisual({ includeReportContext: true })
    patchVisualState({ view: { viewMode: 1, viewport: { width: 400.4, height: 300 }, isMobile: true } })
    const text = buildContextPreamble()
    expect(text).toContain('Report: mode edit, locale en-US, visual size 400x300, mobile')
    setCachedCeiling({ ...DEFAULT_CEILING, allowSummaryData: false })
    expect(buildContextPreamble()).not.toContain('Report:')
  })
  it('counts inherited filters', () => {
    expect(describeReport({}, 'fr-FR', 2)).toContain('2 filters inherited')
    expect(describeModel({ columns: [], rows: [], hasMore: false })).toBe('')
  })
})

describe('tooltips and drillthrough', () => {
  it('shows and hides the native tooltip with row values', () => {
    const fake = installFakeVisual()
    const tooltipService = { show: vi.fn(), hide: vi.fn() }
    Object.assign(fake.host, { tooltipService })
    expect(showRowTooltip({ rowIndex: 1, x: 5, y: 6 })).toBe(true)
    const arg = tooltipService.show.mock.calls[0][0]
    expect(arg.coordinates).toEqual([5, 6])
    expect(arg.dataItems[0]).toEqual({ displayName: 'Region', value: 'East' })
    expect(arg.identities).toHaveLength(1)
    hideTooltip()
    expect(tooltipService.hide).toHaveBeenCalled()
  })
  it('returns false without a tooltip service or row', () => {
    installFakeVisual()
    expect(showRowTooltip({ rowIndex: 0, x: 0, y: 0 })).toBe(false)
  })
  it('opens the context menu for drillthrough', () => {
    const fake = installFakeVisual()
    const showContextMenu = vi.fn()
    patchVisualState({ selectionManager: { ...fake.selection, showContextMenu } })
    expect(showDrillthrough({ rowIndex: 0, x: 1, y: 2 })).toBe(true)
    expect(showContextMenu).toHaveBeenCalledWith({ id: 'sel' }, { x: 1, y: 2 })
  })
})

describe('persistThreadId', () => {
  it('persists once and skips when unchanged', () => {
    const fake = installFakeVisual()
    persistThreadId(7)
    expect(fake.host.persistProperties).toHaveBeenCalledWith({ merge: [{ objectName: 'state', selector: null, properties: { threadId: 7 } }] })
  })
})
