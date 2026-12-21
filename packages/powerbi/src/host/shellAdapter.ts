import { useEffect } from 'react'
import type { HostShellAdapter } from '@snowflake-agents-embed/chat-core/host/hostShellAdapter'
import { usePowerBiAuth } from '../auth/usePowerBiAuth.js'
import { getConfig } from '../config.js'
import { buildFullPreamble } from '../powerbi/context.js'
import { persistThreadId } from '../powerbi/persist.js'
import { useVisualState } from '../powerbi/visualState.js'

function ShareButton() {
  return null
}

export const powerBiShellAdapter: HostShellAdapter = {
  useAuth() {
    const auth = usePowerBiAuth()
    const agentFqn = useVisualState((s) => s.settings.agentFqn)
    const openThreadId = useVisualState((s) => s.restoreThreadId)
    return { ...auth, defaultAgentFqn: agentFqn || undefined, openThreadId }
  },
  useTheme: () => 'default',
  useShellEffects(ctx) {
    useEffect(() => { if (ctx.activeThreadId) persistThreadId(ctx.activeThreadId) }, [ctx.activeThreadId])
  },
  buildContextPreamble: () => buildFullPreamble() || undefined,
  get perUserHistory() {
    return getConfig().authMode === 'entra-sso'
  },
  ShareButton,
}
