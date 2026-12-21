// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { waitFor } from '@testing-library/react'

vi.mock('../components/Layout/AppShell.js', () => ({
  AppShell: ({ initialAgentFqn, openThreadId }: { initialAgentFqn?: string; openThreadId?: number }) => (
    <div data-testid="appshell">{`${initialAgentFqn ?? '-'}:${openThreadId ?? '-'}`}</div>
  ),
}))

import { bootHost } from './bootHost.js'
import { getHostAdapter, resetHostAdapter } from './hostAdapter.js'
import type { HostShellAdapter } from './hostShellAdapter.js'

const adapter = { baseUrl: () => '', headers: () => ({}) }
const shell = {} as HostShellAdapter

let root: HTMLElement
beforeEach(() => {
  root = document.createElement('div')
  document.body.appendChild(root)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  root.remove()
  resetHostAdapter()
  vi.restoreAllMocks()
})

describe('bootHost', () => {
  it('installs the adapter, awaits init, renders AppShell with its result, then afterRender', async () => {
    const afterRender = vi.fn()
    await bootHost({
      adapter, shell, rootElement: root, errorCopy: 'boom',
      init: async () => ({ initialAgentFqn: 'DB.S.A', openThreadId: 7 }),
      afterRender,
    })
    expect(getHostAdapter()).toBe(adapter)
    await waitFor(() => expect(root.textContent).toBe('DB.S.A:7'))
    expect(afterRender).toHaveBeenCalledOnce()
  })

  it('renders the host element instead of AppShell when init returns one', async () => {
    await bootHost({ adapter, shell, rootElement: root, errorCopy: 'boom', init: async () => ({ element: <p>config</p> }) })
    await waitFor(() => expect(root.textContent).toBe('config'))
  })

  it('shows the boot-error screen and calls onBootError when init throws', async () => {
    const onBootError = vi.fn().mockRejectedValue(new Error('sdk not ready'))
    const afterRender = vi.fn()
    await bootHost({
      adapter, shell, rootElement: root, errorCopy: 'Reload and try again',
      init: async () => { throw new Error('handshake failed') },
      afterRender, onBootError,
    })
    await waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toBe('Reload and try again'))
    expect(onBootError).toHaveBeenCalledOnce()
    expect(afterRender).not.toHaveBeenCalled()
  })

  it('does not throw when there is no root element', async () => {
    await expect(bootHost({ adapter, shell, rootElement: null, errorCopy: 'x' })).resolves.toBeUndefined()
  })
})
