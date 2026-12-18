import type { HostShellAdapter } from '@snowflake-agents-embed/chat-core/host/hostShellAdapter'
import { useSlackAuth } from '../auth/useSlackAuth.js'

/** Threads are per user only when each Slack user calls Snowflake with their own token. */
export function perUserHistoryFor(mode: string | undefined): boolean {
  return mode === undefined || mode === '' || mode === 'snowflake-oauth' || mode === 'external-oauth'
}

export const slackShellAdapter: HostShellAdapter = {
  useAuth() {
    return useSlackAuth()
  },
  useTheme: () => 'default',
  useShellEffects() {},
  perUserHistory: perUserHistoryFor(import.meta.env.VITE_SLACK_AUTH_MODE as string | undefined),
}
