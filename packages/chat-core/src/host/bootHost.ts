// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { createElement, StrictMode } from 'react'
import type { ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { setHostAdapter } from './hostAdapter.js'
import type { HostAdapter } from './hostAdapter.js'
import type { HostShellAdapter } from './hostShellAdapter.js'
import { AppShell } from '../components/Layout/AppShell.js'
import { ChatErrorBoundary } from '../components/Layout/ChatErrorBoundary.js'

/** What a host's async init decides about the first render. */
export interface HostBootResult {
  /** Render this instead of AppShell (e.g. a Teams config or sign-in screen). */
  element?: ReactNode
  initialAgentFqn?: string
  openThreadId?: number
}

export interface BootHostOptions {
  adapter: HostAdapter
  shell: HostShellAdapter
  /** Host SDK handshake and any pre-render loading. A throw shows the boot-error screen. */
  init?: () => Promise<HostBootResult | void>
  /** Runs after the first render is scheduled (e.g. tell the host frame the app loaded). */
  afterRender?: () => void
  /** Copy for the boot-error screen; should tell the user how to recover. */
  errorCopy: string
  /** Runs after the boot-error screen is shown (logging is already done). */
  onBootError?: (err: unknown) => void | Promise<void>
  /** Log prefix, e.g. '[tab]'. */
  logTag?: string
  rootElement?: HTMLElement | null
}

export function BootErrorPanel({ message }: { message: string }) {
  return createElement(
    'div',
    {
      role: 'alert',
      style: {
        display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
        height: '100%', gap: 12, padding: 24, textAlign: 'center',
      },
    },
    createElement('p', null, message),
  )
}

/**
 * The one boot sequence every host runs: install the HostAdapter, await the host's init, render
 * AppShell (or the host's alternative screen) inside ChatErrorBoundary, and on any failure show a
 * shared boot-error screen instead of a blank iframe.
 */
export async function bootHost(opts: BootHostOptions): Promise<void> {
  const tag = opts.logTag ?? '[host]'
  const el = opts.rootElement === undefined ? document.getElementById('root') : opts.rootElement
  let root: Root | null = null
  setHostAdapter(opts.adapter)
  try {
    const plan = (await opts.init?.()) ?? {}
    if (!el) throw new Error('missing #root element')
    root = createRoot(el)
    const body = plan.element ?? createElement(AppShell, {
      adapter: opts.shell,
      initialAgentFqn: plan.initialAgentFqn,
      openThreadId: plan.openThreadId,
    })
    root.render(createElement(StrictMode, null, createElement(ChatErrorBoundary, { children: body })))
    opts.afterRender?.()
  } catch (err: unknown) {
    console.error(`${tag} bootstrap failed:`, err)
    if (el) {
      root ??= createRoot(el)
      root.render(createElement(StrictMode, null, createElement(BootErrorPanel, { message: opts.errorCopy })))
    }
    try {
      await opts.onBootError?.(err)
    } catch {
      // The error screen is already up; a failing host notification must not mask it.
    }
  }
}
