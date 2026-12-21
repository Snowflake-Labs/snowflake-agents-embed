// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// End to end through ConversationTurn -> MarkdownMessage -> createWritebackExtension -> ActionChip:
// a write-back fence auto-applies only in an answer streamed live in this page session.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import { ConversationTurn } from '../components/Chat/ConversationTurn.js'
import type { ConversationTurn as TurnType } from '../types.js'
import { resetHostAdapter, setHostAdapter } from '../host/hostAdapter.js'
import { resetCachedCeiling, setCachedCeiling } from './adminCeiling.js'
import { createWritebackExtension } from './registry.js'
import { MAX_AUTO_APPLY_FENCES, resetAutoRunsForTest } from './ActionChip.js'

const KINDS = ['applyFilter']
const fence = (field: string) => '```x-action\n' + JSON.stringify({ action: 'applyFilter', field }) + '\n```'

function turn(overrides: Partial<TurnType> = {}): TurnType {
  return { id: 'a1', role: 'assistant', steps: [], text: fence('R'), citations: [], artifacts: [], status: 'done', ...overrides }
}

let execute: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  execute = vi.fn().mockResolvedValue('Filter applied.')
  setCachedCeiling({ allowSummaryData: true, maxSummaryRows: 500, allowWriteback: true, writebackKinds: KINDS })
  setHostAdapter({
    baseUrl: () => '',
    headers: () => ({}),
    renderMessageExtension: createWritebackExtension([
      { fenceLanguage: 'x-action', kinds: KINDS, autoApplyKinds: KINDS, execute: (a) => execute(a) },
    ]),
  })
})

afterEach(() => {
  resetHostAdapter()
  resetCachedCeiling()
  resetAutoRunsForTest()
  vi.unstubAllGlobals()
})

describe('write-back auto-apply', () => {
  it('runs a fence once in a live answer', async () => {
    const { rerender } = render(<ConversationTurn turn={turn({ live: true })} />)
    await waitFor(() => expect(screen.getByText('Filter applied.')).toBeTruthy())
    rerender(<ConversationTurn turn={turn({ live: true, text: fence('R') + '\n\nDone.' })} />)
    await act(async () => {})
    expect(execute).toHaveBeenCalledOnce()
  })

  it('does not run a fence from thread history; it renders a chip that needs a click', async () => {
    render(<ConversationTurn turn={turn()} />)
    await act(async () => {})
    expect(execute).not.toHaveBeenCalled()
    expect(screen.getByText('Confirm')).toBeTruthy()
  })

  it('never runs or renders a chip for a fence in reasoning text, even in a live streaming turn', async () => {
    const { container } = render(
      <ConversationTurn turn={turn({ live: true, status: 'streaming', text: '', thinking: 'Draft:\n\n' + fence('R') })} />,
    )
    await act(async () => {})
    expect(execute).not.toHaveBeenCalled()
    expect(screen.queryByText('Confirm')).toBeNull()
    expect(container.querySelector('.thinking-text code.language-x-action')).not.toBeNull()
  })

  it(`caps auto-run fences at ${MAX_AUTO_APPLY_FENCES} per answer`, async () => {
    const text = Array.from({ length: MAX_AUTO_APPLY_FENCES + 2 }, (_, i) => fence(`f${i}`)).join('\n\n')
    render(<ConversationTurn turn={turn({ live: true, text })} />)
    await waitFor(() => expect(execute).toHaveBeenCalledTimes(MAX_AUTO_APPLY_FENCES))
    await act(async () => {})
    expect(execute).toHaveBeenCalledTimes(MAX_AUTO_APPLY_FENCES)
    expect(screen.getAllByText('Confirm')).toHaveLength(2)
  })
})
