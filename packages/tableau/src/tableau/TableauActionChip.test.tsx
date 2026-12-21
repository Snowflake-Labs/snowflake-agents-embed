// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MAX_AUTO_APPLY_FENCES, resetAutoApplySlotsForTest } from '@snowflake-agents-embed/chat-core/writeback'
import { TableauActionChip } from './TableauActionChip.js'
import { DEFAULT_CONTEXT_CONFIG, setContextConfig } from './context.js'
import { setCachedCeiling, DEFAULT_CEILING } from './adminCeiling.js'
import { resetExecutedActions } from './TableauActionChip.js'
import { tableauHostAdapter } from '../host/hostAdapter.js'

const openCeiling = () => setCachedCeiling({ ...DEFAULT_CEILING, allowWriteback: true, writebackKinds: ['changeParameter', 'applyFilter', 'clearFilter', 'selectMarks'] })

const params = (name: string) => ({
  name,
  dataType: 'string',
  allowableValues: { type: 'all' },
  changeValueAsync: vi.fn(async (v: unknown) => ({ value: v, formattedValue: String(v) })),
})

afterEach(() => {
  cleanup()
  resetExecutedActions()
  resetAutoApplySlotsForTest()
  setCachedCeiling({ ...DEFAULT_CEILING })
  setContextConfig({ ...DEFAULT_CONTEXT_CONFIG })
  delete (globalThis as any).tableau
})

describe('TableauActionChip', () => {
  it('applies a changeParameter with no Confirm/Cancel buttons', async () => {
    openCeiling()
    const p = params('Rate')
    ;(globalThis as any).tableau = {
      extensions: {
        settings: { get: () => undefined },
        dashboardContent: { dashboard: { getParametersAsync: async () => [p], worksheets: [] } },
      },
    }
    render(<TableauActionChip autoApplyScope="t1" raw={JSON.stringify({ action: 'changeParameter', parameter: 'Rate', value: 'x' })} />)
    expect(screen.queryByRole('button')).toBeNull()
    await vi.waitFor(() => expect(p.changeValueAsync).toHaveBeenCalled())
  })

  it('shows an error for an action the author disabled, without buttons', () => {
    openCeiling()
    setContextConfig({ ...DEFAULT_CONTEXT_CONFIG, writebackKinds: ['applyFilter'] } as any)
    const { container } = render(<TableauActionChip raw={JSON.stringify({ action: 'selectMarks', field: 'Region', values: ['x'] })} />)
    expect(container.querySelector('.tableau-action-error')).not.toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('denies every action under the default ceiling', () => {
    const { container } = render(<TableauActionChip raw={JSON.stringify({ action: 'clearFilter', field: 'Region' })} />)
    expect(container.querySelector('.tableau-action-error')?.textContent).toMatch(/disabled/i)
  })

  it('does not run while streaming', async () => {
    openCeiling()
    const p = params('Rate')
    ;(globalThis as any).tableau = { extensions: { dashboardContent: { dashboard: { getParametersAsync: async () => [p], worksheets: [] } } } }
    render(<TableauActionChip streaming raw={'{"action":"changePar'} />)
    await new Promise((r) => setTimeout(r, 20))
    expect(p.changeValueAsync).not.toHaveBeenCalled()
  })

  it('runs once across re-mounts of the same action', async () => {
    openCeiling()
    const p = params('Rate')
    ;(globalThis as any).tableau = { extensions: { dashboardContent: { dashboard: { getParametersAsync: async () => [p], worksheets: [] } } } }
    const raw = JSON.stringify({ action: 'changeParameter', parameter: 'Rate', value: 'x' })
    const first = render(<TableauActionChip autoApplyScope="t1" raw={raw} />)
    await vi.waitFor(() => expect(p.changeValueAsync).toHaveBeenCalledTimes(1))
    first.unmount()
    render(<TableauActionChip autoApplyScope="t1" raw={raw} />)
    await new Promise((r) => setTimeout(r, 20))
    expect(p.changeValueAsync).toHaveBeenCalledTimes(1)
  })

  it('does not run an action from history (no live scope); Confirm runs it once', async () => {
    openCeiling()
    const p = params('Rate')
    ;(globalThis as any).tableau = { extensions: { dashboardContent: { dashboard: { getParametersAsync: async () => [p], worksheets: [] } } } }
    render(<TableauActionChip raw={JSON.stringify({ action: 'changeParameter', parameter: 'Rate', value: 'h' })} />)
    await new Promise((r) => setTimeout(r, 20))
    expect(p.changeValueAsync).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Confirm'))
    await vi.waitFor(() => expect(p.changeValueAsync).toHaveBeenCalledTimes(1))
  })

  it('Cancel on a history action runs nothing', async () => {
    openCeiling()
    const p = params('Rate')
    ;(globalThis as any).tableau = { extensions: { dashboardContent: { dashboard: { getParametersAsync: async () => [p], worksheets: [] } } } }
    render(<TableauActionChip raw={JSON.stringify({ action: 'changeParameter', parameter: 'Rate', value: 'c' })} />)
    fireEvent.click(screen.getByText('Cancel'))
    expect(screen.getByText(/Cancelled/)).toBeTruthy()
    await new Promise((r) => setTimeout(r, 20))
    expect(p.changeValueAsync).not.toHaveBeenCalled()
  })

  it(`auto-runs at most ${MAX_AUTO_APPLY_FENCES} actions per live answer`, async () => {
    openCeiling()
    const p = params('Rate')
    ;(globalThis as any).tableau = { extensions: { dashboardContent: { dashboard: { getParametersAsync: async () => [p], worksheets: [] } } } }
    const n = MAX_AUTO_APPLY_FENCES + 2
    render(
      <>
        {Array.from({ length: n }, (_, i) => (
          <TableauActionChip key={i} autoApplyScope="t1" raw={JSON.stringify({ action: 'changeParameter', parameter: 'Rate', value: `v${i}` })} />
        ))}
      </>,
    )
    await vi.waitFor(() => expect(p.changeValueAsync).toHaveBeenCalledTimes(MAX_AUTO_APPLY_FENCES))
    await new Promise((r) => setTimeout(r, 20))
    expect(p.changeValueAsync).toHaveBeenCalledTimes(MAX_AUTO_APPLY_FENCES)
    expect(screen.getAllByText('Confirm')).toHaveLength(n - MAX_AUTO_APPLY_FENCES)
  })

  it('the host adapter passes the live-answer scope through (reasoning text never reaches it: chat-core)', async () => {
    openCeiling()
    const p = params('Rate')
    ;(globalThis as any).tableau = { extensions: { dashboardContent: { dashboard: { getParametersAsync: async () => [p], worksheets: [] } } } }
    const text = JSON.stringify({ action: 'changeParameter', parameter: 'Rate', value: 'r' })
    const history = render(<>{tableauHostAdapter.renderMessageExtension!({ language: 'tableau-action', text })}</>)
    await new Promise((r) => setTimeout(r, 20))
    expect(p.changeValueAsync).not.toHaveBeenCalled()
    history.unmount()
    render(<>{tableauHostAdapter.renderMessageExtension!({ language: 'tableau-action', text, autoApplyScope: 't9' })}</>)
    await vi.waitFor(() => expect(p.changeValueAsync).toHaveBeenCalledTimes(1))
  })

  it('names the author allowlist, not the admin ceiling, when the author allows nothing', () => {
    openCeiling()
    setContextConfig({ ...DEFAULT_CONTEXT_CONFIG, writebackKinds: [] } as any)
    render(<TableauActionChip raw={JSON.stringify({ action: 'applyFilter', field: 'Region', values: ['West'] })} />)
    expect(screen.getByText('Action "applyFilter" is not allowed.')).toBeTruthy()
  })
})
