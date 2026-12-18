import { describe, expect, it, vi } from 'vitest'
import { act } from '@testing-library/react'
import { setCachedCeiling, DEFAULT_CEILING } from '@snowflake-agents-embed/chat-core/writeback'
import { createFakeHost, SALES_DATAVIEW } from './test/fakeVisualHost.js'
import { getVisualState } from './powerbi/visualState.js'

const mounted = vi.hoisted(() => ({ mountHost: vi.fn(() => ({ unmount: vi.fn() })) }))
vi.mock('@snowflake-agents-embed/chat-core/host/mountHost', () => ({ ...mounted, startDraftThread: vi.fn() }))

import { Visual } from './visual.js'

function make() {
  const { host, selection } = createFakeHost()
  const events = { renderingStarted: vi.fn(), renderingFinished: vi.fn(), renderingFailed: vi.fn() }
  const element = document.createElement('div')
  const visual = new Visual({ host: { ...host, eventService: events, colorPalette: { isHighContrast: true, foreground: { value: '#fff' }, background: { value: '#000' } } }, element })
  return { visual, events, element, host, selection }
}

describe('Visual', () => {
  it('renders an inline error panel and logs when the constructor throws', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    mounted.mountHost.mockImplementationOnce(() => { throw new Error('mount exploded') })
    const { element } = make()
    const panel = element.querySelector('[data-visual-error="constructor"]')
    expect(panel?.textContent).toContain('mount exploded')
    expect(err).toHaveBeenCalled()
    err.mockRestore()
  })

  it('mounts once and pushes updates into the store', async () => {
    const { visual, events, element } = make()
    await act(async () => {})
    expect(element.querySelector('#root')).not.toBeNull()
    visual.update({ dataViews: [{ ...SALES_DATAVIEW, metadata: { objects: { agent: { agentFqn: 'A.B.C' } } } }], jsonFilters: [{ a: 1 }], type: 2 })
    const s = getVisualState()
    expect(s.model.columns).toHaveLength(4)
    expect(s.settings.agentFqn).toBe('A.B.C')
    expect(s.jsonFilters).toHaveLength(1)
    expect(s.isHighContrast).toBe(true)
    expect(s.updateSeq).toBe(1)
    expect(events.renderingStarted).toHaveBeenCalledTimes(1)
    expect(events.renderingFinished).toHaveBeenCalledTimes(1)
  })

  it('reports rendering failures', () => {
    const { visual, events } = make()
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    visual.update({ dataViews: [{ get table(): never { throw new Error('boom') } }] })
    err.mockRestore()
    expect(events.renderingFailed).toHaveBeenCalledWith(expect.anything(), 'boom')
  })

  it('fetches more data only when summary data is enabled and rows are capped', () => {
    const { visual, host } = make()
    const dv = { metadata: { segment: {}, objects: { context: { includeSummaryData: true, maxSummaryRows: 100 } } }, table: SALES_DATAVIEW.table }
    setCachedCeiling({ ...DEFAULT_CEILING, allowSummaryData: false })
    visual.update({ dataViews: [dv], type: 2 })
    expect(host.fetchMoreData).not.toHaveBeenCalled()
    setCachedCeiling({ ...DEFAULT_CEILING, allowSummaryData: true })
    visual.update({ dataViews: [dv], type: 2 })
    expect(host.fetchMoreData).toHaveBeenCalledTimes(1)
  })

  it('builds a formatting model and unmounts cleanly', () => {
    const { visual } = make()
    visual.update({ dataViews: [SALES_DATAVIEW] })
    const model = visual.getFormattingModel() as { cards: unknown[] }
    expect(model.cards.length).toBe(3)
    visual.destroy()
    expect(getVisualState().host).toBeNull()
  })
})
