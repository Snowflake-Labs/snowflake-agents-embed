// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { useBreakpoint } from './useBreakpoint.js'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function Shell({ loading }: { loading: boolean }) {
  const { bp, ref } = useBreakpoint()
  if (loading) return <p>loading</p>
  return <div ref={ref} data-testid="shell" data-bp={bp} />
}

describe('useBreakpoint', () => {
  it('observes a shell that mounts after a loading screen', () => {
    const observed: Element[] = []
    vi.stubGlobal('ResizeObserver', class {
      observe(el: Element) { observed.push(el) }
      disconnect() {}
    })
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(440)
    const { rerender, getByTestId } = render(<Shell loading />)
    rerender(<Shell loading={false} />)
    expect(observed).toEqual([getByTestId('shell')])
    expect(getByTestId('shell').dataset.bp).toBe('narrow')
  })
})
