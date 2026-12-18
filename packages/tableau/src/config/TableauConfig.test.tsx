import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { clampConfig, DEFAULT_CEILING, TableauConfig } from './TableauConfig.js'
import * as adminCeiling from '../tableau/adminCeiling.js'
import { installFakeTableau } from '../test/fakeTableau.js'
import { DEFAULT_CONTEXT_CONFIG } from '../tableau/context.js'

describe('clampConfig', () => {
  it('greys out summary data and write-back when the admin ceiling disables them', () => {
    const { config, kinds } = clampConfig(
      { ...DEFAULT_CONTEXT_CONFIG, includeSummaryData: true, maxSummaryRows: 9999 },
      { ...DEFAULT_CEILING, allowSummaryData: false, maxSummaryRows: 50, allowWriteback: false, writebackKinds: [] },
      ['applyFilter'],
    )
    expect(config.includeSummaryData).toBe(false)
    expect(config.maxSummaryRows).toBe(50)
    expect(kinds).toEqual([])
  })

  it('intersects author write-back kinds with the ceiling', () => {
    const { kinds } = clampConfig(
      DEFAULT_CONTEXT_CONFIG,
      { ...DEFAULT_CEILING, allowWriteback: true, writebackKinds: ['applyFilter', 'clearFilter'] },
      ['applyFilter', 'selectMarks'],
    )
    expect(kinds).toEqual(['applyFilter'])
  })
})

describe('TableauConfig component', () => {
  const saved: { key?: string; value?: string; closed?: string } = {}

  beforeEach(() => {
    vi.spyOn(adminCeiling, 'refreshAdminCeiling').mockImplementation(async () => DEFAULT_CEILING)
    installFakeTableau({ name: 'd', worksheets: [] })
    const ext = (globalThis as any).tableau.extensions
    ext.settings.set = (k: string, v: string) => { saved.key = k; saved.value = v }
    ext.ui.closeDialog = (r: string) => { saved.closed = r }
    for (const k of Object.keys(saved)) delete (saved as any)[k]
  })
  afterEach(() => {
    vi.restoreAllMocks()
    delete (globalThis as any).tableau
    localStorage.clear()
  })

  it('locks write-back and summary data under the default-deny ceiling', async () => {
    const locked = { ...DEFAULT_CEILING, allowSummaryData: false }
    vi.spyOn(adminCeiling, 'refreshAdminCeiling').mockImplementation(async () => locked)
    render(<TableauConfig ceiling={locked} />)
    expect(await screen.findByText(/Write-back is locked by the admin ceiling/)).toBeTruthy()
    expect((screen.getByLabelText('Summary data') as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByLabelText('Apply filter') as HTMLInputElement).disabled).toBe(true)
  })

  it('saves clamped settings and closes the dialog', async () => {
    const open = { ...DEFAULT_CEILING, allowWriteback: true, writebackKinds: ['applyFilter' as const] }
    vi.spyOn(adminCeiling, 'refreshAdminCeiling').mockImplementation(async () => open)
    render(<TableauConfig ceiling={open} />)
    fireEvent.click(screen.getByLabelText('Apply filter'))
    expect((screen.getByLabelText('Clear filter') as HTMLInputElement).disabled).toBe(true)
    fireEvent.click(screen.getByText('Save'))
    await waitFor(() => expect(saved.closed).toBe('saved'))
    expect(saved.key).toBe('agents-embed-context')
    expect(JSON.parse(saved.value!).writebackKinds).toEqual(['applyFilter'])
  })

  it('saves a valid agent and drops an invalid one', async () => {
    render(<TableauConfig />)
    const input = screen.getByLabelText('Agent') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'not an agent' } })
    expect(screen.getByText(/Not a valid agent name/)).toBeTruthy()
    fireEvent.click(screen.getByText('Save'))
    await waitFor(() => expect(saved.closed).toBe('saved'))
    expect(JSON.parse(saved.value!).agentFqn).toBe('')

    delete saved.closed
    fireEvent.change(input, { target: { value: 'SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT' } })
    fireEvent.click(screen.getByText('Save'))
    await waitFor(() => expect(saved.closed).toBe('saved'))
    expect(JSON.parse(saved.value!).agentFqn).toBe('SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT')
  })

  it('ignores corrupt saved settings', async () => {
    ;(globalThis as any).tableau.extensions.settings.get = () => '{not json'
    render(<TableauConfig />)
    expect(await screen.findByText('Configure Snowflake Agents')).toBeTruthy()
  })
})
