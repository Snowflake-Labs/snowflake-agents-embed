import type { HostShellAdapter } from '@snowflake-agents-embed/chat-core/host/hostShellAdapter'
import { useSalesforceAuth } from './useSalesforceAuth.js'
import { buildContextPreamble, getRecord, getSettings, writebackPreamble } from '../salesforce/context.js'
import { allowedWritebackKinds } from '../salesforce/effective.js'

/** Threads are per user only when each viewer calls Snowflake as themselves. */
export function perUserHistoryFor(mode: string | undefined): boolean {
  return mode === undefined || mode === '' || mode === 'external-oauth'
}

export const salesforceShellAdapter: HostShellAdapter = {
  useAuth() {
    const { token, ready, loading, error, currentUserName, onRetry } = useSalesforceAuth()
    const defaultAgentFqn = getSettings().agentFqn
    return { ready, token, error, loading, currentUserName, onRetry, defaultAgentFqn }
  },
  useTheme: () => 'default',
  useShellEffects() {},
  buildContextPreamble() {
    const ctx = buildContextPreamble()
    const hint = writebackPreamble(allowedWritebackKinds(), Object.keys(getRecord()?.fields ?? {}))
    if (!ctx && !hint) return undefined
    return [ctx, hint].filter(Boolean).join('\n')
  },
  perUserHistory: perUserHistoryFor(import.meta.env.VITE_SALESFORCE_AUTH_MODE),
}
