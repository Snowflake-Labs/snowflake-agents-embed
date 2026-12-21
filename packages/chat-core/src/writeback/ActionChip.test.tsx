import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ActionChip, MAX_AUTO_APPLY_FENCES, resetAutoRunsForTest } from './ActionChip.js'
import { chipReducer, IDLE_CHIP, shouldAutoApply } from './chipState.js'
import { resetCachedCeiling, setCachedCeiling } from './adminCeiling.js'
import type { WritebackRegistration } from './fence.js'

const KINDS = ['applyFilter', 'clearFilter', 'selectMarks']
const open = { allowSummaryData: true, maxSummaryRows: 500, allowWriteback: true, writebackKinds: KINDS }

function reg(execute: WritebackRegistration['execute'], extra: Partial<WritebackRegistration> = {}): WritebackRegistration {
  return { fenceLanguage: 'x-action', kinds: KINDS, execute, autoApplyKinds: ['applyFilter', 'clearFilter'], ...extra }
}

afterEach(() => {
  resetCachedCeiling()
  resetAutoRunsForTest()
})

describe('shouldAutoApply', () => {
  it('auto-applies listed kinds unless the author asked for a prompt', () => {
    expect(shouldAutoApply('applyFilter', reg(vi.fn()))).toBe(true)
    expect(shouldAutoApply('applyFilter', reg(vi.fn(), { promptBeforeAuto: () => true }))).toBe(false)
    expect(shouldAutoApply('selectMarks', reg(vi.fn()))).toBe(false)
  })
})

describe('chipReducer', () => {
  it('moves idle -> applying -> done/error and ignores events once settled', () => {
    const applying = chipReducer(IDLE_CHIP, { type: 'apply', message: 'go' })
    expect(applying.status).toBe('applying')
    expect(chipReducer(applying, { type: 'cancel' })).toBe(applying)
    const done = chipReducer(applying, { type: 'done', message: 'ok' })
    expect(done).toEqual({ status: 'done', message: 'ok' })
    expect(chipReducer(done, { type: 'error', message: 'late' })).toBe(done)
    expect(chipReducer(IDLE_CHIP, { type: 'cancel' }).status).toBe('cancelled')
  })
})

describe('ActionChip', () => {
  it('shows the ceiling error when write-back is off (the default)', () => {
    const execute = vi.fn(async () => 'x')
    render(<ActionChip raw={JSON.stringify({ action: 'applyFilter' })} registration={reg(execute)} />)
    expect(screen.getByText(/disabled by the admin ceiling/)).toBeTruthy()
    expect(execute).not.toHaveBeenCalled()
  })

  it('auto-applies a filter under an open ceiling', async () => {
    setCachedCeiling(open)
    const execute = vi.fn(async () => 'Filter applied.')
    render(<ActionChip raw={JSON.stringify({ action: 'applyFilter', field: 'R' })} registration={reg(execute)} autoApplyScope="t1" />)
    await waitFor(() => expect(screen.getByText('Filter applied.')).toBeTruthy())
    expect(execute).toHaveBeenCalledOnce()
  })

  it('confirms before running and cancels without running', async () => {
    setCachedCeiling(open)
    const execute = vi.fn(async () => 'Selected.')
    const raw = JSON.stringify({ action: 'selectMarks', field: 'R' })
    const { unmount } = render(<ActionChip raw={raw} registration={reg(execute)} />)
    fireEvent.click(screen.getByText('Cancel'))
    expect(screen.getByText(/Cancelled/)).toBeTruthy()
    expect(execute).not.toHaveBeenCalled()
    unmount()
    render(<ActionChip raw={raw} registration={reg(execute)} />)
    expect(execute).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Confirm'))
    await waitFor(() => expect(screen.getByText('Selected.')).toBeTruthy())
  })

  it('shows the registration description as the Confirm prompt', () => {
    setCachedCeiling(open)
    const r = { ...reg(vi.fn(async () => 'x')), describe: (a: { action: string }) => `Do ${a.action} now?` }
    render(<ActionChip raw={JSON.stringify({ action: 'selectMarks', field: 'R' })} registration={r} />)
    expect(screen.getByText('Do selectMarks now?')).toBeTruthy()
    expect(screen.getByText('Confirm')).toBeTruthy()
  })

  it('holds a placeholder, not an error, while the fence is still streaming in', () => {
    setCachedCeiling(open)
    const execute = vi.fn(async () => 'x')
    const { rerender } = render(<ActionChip raw={'{"action":"selectMa'} registration={reg(execute)} streaming />)
    expect(screen.getByText('Preparing action…')).toBeTruthy()
    expect(screen.queryByText(/Invalid/)).toBeNull()
    rerender(<ActionChip raw={'{"action":"selectMarks","field":"R"}'} registration={reg(execute)} streaming />)
    expect(screen.getByText('Confirm')).toBeTruthy()
    rerender(<ActionChip raw={'{"action":"selectMa'} registration={reg(execute)} />)
    expect(screen.getByText(/Invalid/)).toBeTruthy()
  })

  it('surfaces execute errors', async () => {
    setCachedCeiling(open)
    render(<ActionChip raw={JSON.stringify({ action: 'applyFilter' })} registration={reg(async () => { throw new Error('boom') })} autoApplyScope="t1" />)
    await waitFor(() => expect(screen.getByText('boom')).toBeTruthy())
  })

  it('enforces a ceiling tightened after render, at execution time', async () => {
    setCachedCeiling(open)
    const execute = vi.fn(async () => 'x')
    render(<ActionChip raw={JSON.stringify({ action: 'selectMarks', field: 'R' })} registration={reg(execute)} />)
    const confirm = screen.getByText('Confirm')
    act(() => { /* ceiling revoked while the chip is on screen */ })
    resetCachedCeiling()
    fireEvent.click(confirm)
    await waitFor(() => expect(screen.getByText(/disabled by the admin ceiling/)).toBeTruthy())
    expect(execute).not.toHaveBeenCalled()
  })

  it('does not re-run an auto-applied action when the chip remounts', async () => {
    setCachedCeiling(open)
    const execute = vi.fn().mockResolvedValue('ok')
    const raw = JSON.stringify({ action: 'applyFilter', field: 'a', values: ['b'] })
    const first = render(<ActionChip raw={raw} registration={reg(execute)} autoApplyScope="t1" />)
    await waitFor(() => expect(execute).toHaveBeenCalledTimes(1))
    first.unmount()
    render(<ActionChip raw={raw} registration={reg(execute)} autoApplyScope="t1" />)
    await act(async () => {})
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it('never auto-runs without a live-answer scope (history, forks): it waits for Confirm', async () => {
    setCachedCeiling(open)
    const execute = vi.fn().mockResolvedValue('ok')
    render(<ActionChip raw={JSON.stringify({ action: 'applyFilter', field: 'a' })} registration={reg(execute)} />)
    await act(async () => {})
    expect(execute).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Confirm'))
    await waitFor(() => expect(execute).toHaveBeenCalledOnce())
  })

  it("does not re-run a live answer's action when it remounts after the dedupe window", async () => {
    const now = vi.spyOn(Date, 'now')
    try {
      setCachedCeiling(open)
      const execute = vi.fn().mockResolvedValue('ok')
      const raw = JSON.stringify({ action: 'applyFilter', field: 'a' })
      now.mockReturnValue(1_000_000)
      const first = render(<ActionChip raw={raw} registration={reg(execute)} autoApplyScope="t1" />)
      await waitFor(() => expect(execute).toHaveBeenCalledTimes(1))
      first.unmount()
      now.mockReturnValue(1_000_000 + 60_000)
      render(<ActionChip raw={raw} registration={reg(execute)} autoApplyScope="t1" />)
      await act(async () => {})
      expect(execute).toHaveBeenCalledTimes(1)
      expect(screen.getByText('ok')).toBeTruthy()
    } finally {
      now.mockRestore()
    }
  })

  it(`auto-runs at most ${MAX_AUTO_APPLY_FENCES} fences per answer; the rest wait for Confirm`, async () => {
    setCachedCeiling(open)
    const execute = vi.fn().mockResolvedValue('ok')
    const n = MAX_AUTO_APPLY_FENCES + 2
    render(
      <>
        {Array.from({ length: n }, (_, i) => (
          <ActionChip key={i} raw={JSON.stringify({ action: 'applyFilter', field: `f${i}` })} registration={reg(execute)} autoApplyScope="t1" />
        ))}
      </>,
    )
    await waitFor(() => expect(execute).toHaveBeenCalledTimes(MAX_AUTO_APPLY_FENCES))
    expect(screen.getAllByText('Confirm')).toHaveLength(n - MAX_AUTO_APPLY_FENCES)
  })
})
