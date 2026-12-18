// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { createElement, StrictMode } from 'react'
import type { ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { setHostAdapter } from './hostAdapter.js'
import type { HostAdapter } from './hostAdapter.js'
import type { HostShellAdapter } from './hostShellAdapter.js'
import { AppShell } from '../components/Layout/AppShell.js'
import { ChatErrorBoundary } from '../components/Layout/ChatErrorBoundary.js'
import { useChatStore } from '../store/chatStore.js'

export interface MountHostOptions {
  adapter: HostAdapter
  shell: HostShellAdapter
  element: HTMLElement
  /** Rendered beside AppShell inside the error boundary (e.g. a host-owned floating action). */
  extras?: ReactNode
}

/**
 * Synchronous mount for hosts that own the render target and its lifecycle (a visual that is
 * created and destroyed by its container), unlike bootHost, which runs once per page load.
 */
export function mountHost(opts: MountHostOptions): { unmount(): void } {
  setHostAdapter(opts.adapter)
  const root = createRoot(opts.element)
  root.render(
    createElement(
      StrictMode,
      null,
      createElement(ChatErrorBoundary, {
        children: [createElement(AppShell, { key: 'shell', adapter: opts.shell }), opts.extras],
      }),
    ),
  )
  return { unmount: () => root.unmount() }
}

/** Opens a fresh thread with the composer prefilled. */
export function startDraftThread(text: string): void {
  const store = useChatStore.getState()
  store.setDraft(store.newThread(), text)
}
