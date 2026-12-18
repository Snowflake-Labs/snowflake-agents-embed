// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { useEffect, useSyncExternalStore } from 'react'
import type { HostShellAdapter } from '@snowflake-agents-embed/chat-core/host/hostShellAdapter'
import type { EmbedEvent, ThemeMode } from '@snowflake-agents/web-sdk/protocol'
import { actionsPreamble, contextPreamble } from '../web/context.js'
import { effectiveActions } from '../web/effective.js'
import { getBridge } from './bridge.js'
import { getEmbedState, useEmbedState } from './state.js'
import { useWebSdkAuth } from './useWebSdkAuth.js'

const DARK_QUERY = '(prefers-color-scheme: dark)'

function subscribeScheme(fn: () => void): () => void {
  if (typeof window.matchMedia !== 'function') return () => {}
  const mq = window.matchMedia(DARK_QUERY)
  mq.addEventListener('change', fn)
  return () => mq.removeEventListener('change', fn)
}

function prefersDark(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia(DARK_QUERY).matches
}

/** chat-core theme name for the page's mode; `auto` follows the OS scheme. */
export function resolveTheme(mode: ThemeMode, dark: boolean): string {
  if (mode === 'dark') return 'dark'
  if (mode === 'light') return 'default'
  return dark ? 'dark' : 'default'
}

function notify(event: EmbedEvent): void {
  try {
    getBridge().notify(event)
  } catch {
    // No bridge outside an embedding page.
  }
}

export const webSdkShellAdapter: HostShellAdapter = {
  useAuth() {
    const auth = useWebSdkAuth()
    return { ...auth, defaultAgentFqn: getEmbedState().agent }
  },
  useTheme() {
    const mode = useEmbedState((s) => s.theme)
    const dark = useSyncExternalStore(subscribeScheme, prefersDark)
    return resolveTheme(mode, dark)
  },
  useShellEffects({ activeThreadId, agentFqn }) {
    useEffect(() => {
      notify({ type: 'threadChange', threadId: activeThreadId === undefined ? null : String(activeThreadId) })
    }, [activeThreadId])
    useEffect(() => {
      if (agentFqn) notify({ type: 'agentChange', agent: agentFqn })
    }, [agentFqn])
  },
  buildContextPreamble() {
    const s = getEmbedState()
    const parts = [s.allowPageContext ? contextPreamble(s.context) : undefined, actionsPreamble(effectiveActions())].filter(Boolean)
    return parts.length ? parts.join('\n') : undefined
  },
  // Read at render: main.tsx sets the mode from /session/info before AppShell mounts.
  get perUserHistory() {
    return getEmbedState().perUserHistory
  },
}
