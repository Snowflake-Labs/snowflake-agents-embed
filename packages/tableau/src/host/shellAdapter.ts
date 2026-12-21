import type { HostShellAdapter } from '@snowflake-agents-embed/chat-core/host/hostShellAdapter'
import { useTableauAuth } from '../auth/useTableauAuth.js'
import { buildContextPreamble, getContextConfig, worksheetNames, writebackPreamble } from '../tableau/context.js'
import { allowedWritebackKinds } from '../tableau/effectiveWriteback.js'

/** Threads are per user only when each viewer calls Snowflake with their own OAuth token. */
export function perUserHistoryFor(mode: string | undefined): boolean {
  return mode === 'snowflake-oauth' || mode === 'external-oauth'
}

export const tableauShellAdapter: HostShellAdapter = {
  useAuth() {
    const { token, ready, loading, error, currentUserName, onRetry } = useTableauAuth()
    // Saved per zone by the Configure dialog; a default, so the agent picker still works.
    const defaultAgentFqn = getContextConfig().agentFqn || undefined
    return { ready, token, error, loading, currentUserName, onRetry, defaultAgentFqn }
  },
  useTheme: () => 'default',
  useShellEffects() {},
  buildContextPreamble() {
    const ctx = buildContextPreamble()
    const hint = writebackPreamble(allowedWritebackKinds(), worksheetNames())
    if (!ctx && !hint) return undefined
    return [ctx, hint].filter(Boolean).join('\n')
  },
  perUserHistory: perUserHistoryFor(import.meta.env.VITE_TABLEAU_AUTH_MODE),
}
