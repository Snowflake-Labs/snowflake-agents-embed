import type { HostShellAdapter } from '@snowflake-agents-embed/chat-core/host/hostShellAdapter'
import { useSapAuth } from './useSapAuth.js'
import { getEdgeInfo } from './state.js'
import { buildContextPreamble, getSettings, getTheme, writebackPreamble } from '../sap/context.js'
import { allowedWritebackKinds } from '../sap/effective.js'

export const sapShellAdapter: HostShellAdapter = {
  useAuth() {
    const { token, ready, loading, error, currentUserName, onRetry } = useSapAuth()
    const defaultAgentFqn = getSettings().agentFqn
    return { ready, token, error, loading, currentUserName, onRetry, defaultAgentFqn }
  },
  useTheme: () => (getTheme() === 'dark' ? 'dark' : 'default'),
  useShellEffects() {},
  buildContextPreamble() {
    const s = getSettings()
    const ctx = buildContextPreamble()
    const hint = writebackPreamble(allowedWritebackKinds(), s.updatableFields, s.createObjects)
    if (!ctx && !hint) return undefined
    return [ctx, hint].filter(Boolean).join('\n')
  },
  // Read at render: main.tsx loads /session/info before AppShell mounts.
  get perUserHistory() {
    return getEdgeInfo().perUserHistory
  },
}
