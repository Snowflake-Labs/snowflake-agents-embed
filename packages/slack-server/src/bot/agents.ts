// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { listAgentsForUser } from '@snowflake-agents-embed/cortex-server/snowflake/list-agents'
import { resolveAuthorizedAgent, type AgentEntry, type AgentAuthResult } from '@snowflake-agents-embed/cortex-server/snowflake/agent-ref'
import type { SnowflakeCredential } from '@snowflake-agents-embed/cortex-server/snowflake/credential'
import type { SlackClient } from '../slack/web-api.js'
import type { BotDeps } from './deps.js'

export interface Where {
  teamId: string
  channelId: string
  userId: string
  /** A DM or the assistant pane: the user's own choice wins. Otherwise the channel default. */
  personal: boolean
}

/** Channel: channel default, then DEFAULT_AGENT_FQN. DM / pane: the user's choice, then the default. */
export async function pickAgent(deps: BotDeps, w: Where): Promise<string> {
  const chosen = w.personal
    ? await deps.state.getUserAgent(w.teamId, w.userId)
    : await deps.state.getChannelAgent(w.teamId, w.channelId)
  return chosen || deps.config.defaultAgentFqn
}

export function authorizeAgent(deps: BotDeps, fqn: string): AgentAuthResult {
  return resolveAuthorizedAgent(fqn, deps.config.agentDiscovery, deps.config.agentAllowList)
}

/** Static mode: the admin allow-list. Dynamic: what the caller's role can see (SHOW AGENTS). */
export async function availableAgents(deps: BotDeps, cred: SnowflakeCredential): Promise<AgentEntry[]> {
  if (deps.config.agentDiscovery === 'static') return deps.config.agentAllowList
  try {
    return await listAgentsForUser(deps.config.snowflakeAccount, cred)
  } catch (e) {
    console.warn(`[slack] list agents failed: ${e instanceof Error ? e.message : String(e)}`)
    return []
  }
}

/** Workspace admins and owners (users.info), plus anyone in SLACK_CHANNEL_ADMINS. */
export async function isChannelAdmin(deps: BotDeps, slack: SlackClient, userId: string): Promise<boolean> {
  if (deps.config.channelAdmins.includes(userId)) return true
  try {
    const r = await slack.call<{ user?: { is_admin?: boolean; is_owner?: boolean } }>('users.info', { user: userId })
    return Boolean(r.user?.is_admin || r.user?.is_owner)
  } catch {
    return false
  }
}
