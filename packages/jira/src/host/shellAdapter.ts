import { useSyncExternalStore } from 'react'
import type { HostShellAdapter } from '@snowflake-agents-embed/chat-core/host/hostShellAdapter'
import { authMode, useJiraAuth } from './useJiraAuth.js'
import { buildContextPreamble, getSettings, writebackPreamble } from '../jira/context.js'
import { allowedWritebackKinds } from '../jira/effective.js'

/** Threads are per user only when each viewer calls Snowflake as themselves. */
export function perUserHistoryFor(mode: string): boolean {
  return mode === 'external-oauth'
}

// view.theme.enable() sets data-color-mode on <html> and updates it when the Jira theme changes.
function subscribeColorMode(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-color-mode'] })
  return () => observer.disconnect()
}

export const colorModeTheme = (): string => (document.documentElement.dataset.colorMode === 'dark' ? 'dark' : 'default')

export const jiraShellAdapter: HostShellAdapter = {
  useAuth() {
    const { token, ready, loading, error, currentUserName, onRetry } = useJiraAuth()
    return { ready, token, error, loading, currentUserName, onRetry, defaultAgentFqn: getSettings().agentFqn }
  },
  useTheme: () => useSyncExternalStore(subscribeColorMode, colorModeTheme),
  useShellEffects() {},
  buildContextPreamble() {
    const parts = [buildContextPreamble(), writebackPreamble(allowedWritebackKinds())].filter(Boolean)
    return parts.length ? parts.join('\n') : undefined
  },
  perUserHistory: perUserHistoryFor(authMode()),
}
