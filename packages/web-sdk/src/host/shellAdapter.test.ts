// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { fakeBridge } from '../test/fakeBridge.js'
import { setBridge } from './bridge.js'
import { resolveTheme, webSdkShellAdapter } from './shellAdapter.js'
import { resetEmbedState, setEmbedState } from './state.js'

afterEach(() => {
  setBridge(null)
  resetEmbedState()
})

describe('resolveTheme', () => {
  it('maps page modes to chat-core themes', () => {
    expect(resolveTheme('light', true)).toBe('default')
    expect(resolveTheme('dark', false)).toBe('dark')
    expect(resolveTheme('auto', true)).toBe('dark')
    expect(resolveTheme('auto', false)).toBe('default')
  })
})

describe('webSdkShellAdapter', () => {
  it('useTheme follows setTheme pushes', () => {
    setEmbedState({ theme: 'light' })
    const { result } = renderHook(() => webSdkShellAdapter.useTheme())
    expect(result.current).toBe('default')
    act(() => setEmbedState({ theme: 'dark' }))
    expect(result.current).toBe('dark')
  })

  it('perUserHistory reads the edge mode at render', () => {
    expect(webSdkShellAdapter.perUserHistory).toBe(false)
    setEmbedState({ perUserHistory: true })
    expect(webSdkShellAdapter.perUserHistory).toBe(true)
  })

  it('reports thread and agent changes to the page', () => {
    const { notify } = fakeBridge()
    const { rerender } = renderHook((p: { t?: number; a?: string }) => webSdkShellAdapter.useShellEffects({ ready: true, activeThreadId: p.t, agentFqn: p.a }), { initialProps: {} })
    expect(notify).toHaveBeenCalledWith({ type: 'threadChange', threadId: null })
    rerender({ t: 42, a: 'DB.S.A' })
    expect(notify).toHaveBeenCalledWith({ type: 'threadChange', threadId: '42' })
    expect(notify).toHaveBeenCalledWith({ type: 'agentChange', agent: 'DB.S.A' })
  })

  it('does not throw without a bridge', () => {
    expect(() => renderHook(() => webSdkShellAdapter.useShellEffects({ ready: true, agentFqn: 'DB.S.A' }))).not.toThrow()
  })
})
