import { useSyncExternalStore } from 'react'
import type { HostShellAdapter } from '@snowflake-agents-embed/chat-core/host/hostShellAdapter'
import { useSigmaAuth } from '../auth/useSigmaAuth.js'
import { buildFullPreamble } from '../sigma/context.js'
import { getState, subscribeState } from '../sigma/state.js'

/** Threads are per user only when each viewer calls Snowflake with their own OAuth token. */
export function perUserHistoryFor(mode: string | undefined): boolean {
  return mode === 'snowflake-oauth' || mode === 'external-oauth'
}

export const sigmaShellAdapter: HostShellAdapter = {
  useAuth() {
    const { token, ready, loading, error, onRetry } = useSigmaAuth()
    // Set by the author in the editor panel; a default, so the agent picker still works.
    const agent = useSyncExternalStore(subscribeState, () => getState().config.agent)
    const defaultAgentFqn = typeof agent === 'string' && agent.trim() ? agent.trim() : undefined
    return { ready, token, error, loading, onRetry, defaultAgentFqn }
  },
  useTheme: () => 'default',
  useShellEffects() {},
  buildContextPreamble() {
    return buildFullPreamble() || undefined
  },
  perUserHistory: perUserHistoryFor(import.meta.env.VITE_SIGMA_AUTH_MODE),
}
