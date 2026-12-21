// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import type { SnowflakeCredential } from '@snowflake-agents-embed/cortex-server/snowflake/credential'
import { serviceCredential, turnIdentity } from '../lib/auth.js'
import { handleCommand, type SlashCommand } from './commands.js'
import { errMsg, text, type Ack, type BotDeps, type Caller } from './deps.js'
import { eventUser, handleEvent, type EventCallback } from './events.js'
import { handleInteraction, type InteractionPayload } from './interactivity.js'
import { createMembershipChecker, membershipAllowed, NOT_A_MEMBER_COPY, type MembershipChecker } from './membership.js'

const DEDUPE_MAX = 5000
const DEDUPE_TTL_MS = 60 * 60_000
const DEDUPE_TTL_S = DEDUPE_TTL_MS / 1000

export type Inbound =
  | { kind: 'event'; body: EventCallback }
  | { kind: 'command'; body: SlashCommand }
  | { kind: 'interaction'; body: InteractionPayload }

/**
 * Recently seen event ids, oldest first (Map keeps insertion order). Slack retries for up to ~1 h.
 * This is the cheap first layer; the durable claim in `work` covers other replicas and restarts.
 */
export class SeenEvents {
  private readonly seen = new Map<string, number>()
  constructor(private readonly now: () => number = Date.now, private readonly max = DEDUPE_MAX) {}

  /** True the first time an id is seen within the TTL. */
  claim(id: string): boolean {
    const t = this.now()
    const at = this.seen.get(id)
    if (at !== undefined && t - at < DEDUPE_TTL_MS) return false
    this.seen.delete(id)
    this.seen.set(id, t)
    while (this.seen.size > this.max) this.seen.delete(this.seen.keys().next().value as string)
    return true
  }
}

function who(m: Inbound): { teamId?: string; userId?: string; userTeam?: string } {
  if (m.kind === 'event') return { teamId: m.body.team_id, userId: eventUser(m.body), userTeam: m.body.event?.user_team }
  if (m.kind === 'command') return { teamId: m.body.team_id, userId: m.body.user_id, userTeam: m.body.user_team }
  return { teamId: m.body.team?.id, userId: m.body.user?.id, userTeam: m.body.user?.team_id }
}

/** A polite, private refusal for a guest or an external user, where Slack gives us somewhere to put it. */
async function refuse(deps: BotDeps, caller: Caller, m: Inbound): Promise<void> {
  const slack = deps.slack(caller.botToken)
  if (m.kind !== 'event') {
    const url = m.body.response_url
    if (url) await slack.respond(url, { response_type: 'ephemeral', replace_original: false, text: NOT_A_MEMBER_COPY })
    return
  }
  const e = m.body.event
  if (e?.type === 'app_home_opened') {
    await slack.call('views.publish', { user_id: caller.userId, view: { type: 'home', blocks: [text(NOT_A_MEMBER_COPY)] } })
  } else if ((e?.type === 'app_mention' || e?.type === 'message') && e.channel) {
    await slack.call('chat.postEphemeral', {
      channel: e.channel,
      user: caller.userId,
      text: NOT_A_MEMBER_COPY,
      ...(e.thread_ts ? { thread_ts: e.thread_ts } : {}),
    })
  }
}

export interface Dispatcher {
  /** Resolves before the ack without network I/O; the caller runs `work` after acking. */
  dispatch(m: Inbound, headers: Headers): Promise<Ack>
}

/**
 * Gate the handler's work on the durable checks, which may hit the state table and so must not
 * delay the 3 s ack: the event claim (once across replicas) and the installation (not revoked).
 */
interface Gate {
  m: Inbound
  caller: Caller
  membership: MembershipChecker
  /** The payload already says the user is from another organization (user_team). */
  external: boolean
}

function gated(deps: BotDeps, ack: Ack, teamId: string, eventId: string | undefined, gate: Gate): Ack {
  const work = ack.work
  if (!work) return ack
  return {
    ...ack,
    work: async () => {
      if (eventId && !(await deps.state.claim(`event:${teamId}:${eventId}`, DEDUPE_TTL_S))) return
      if (!(await deps.installations.active(teamId))) return
      if (gate.caller.userId) {
        const slack = deps.slack(gate.caller.botToken)
        const ok = gate.external
          ? membershipAllowed('external', deps.config)
          : await gate.membership.allowed(slack, teamId, gate.caller.userId)
        if (!ok) {
          console.info(`[slack] refused a guest or external user team=${teamId} user=${gate.caller.userId}`)
          return refuse(deps, gate.caller, gate.m)
        }
      }
      await work()
    },
  }
}

/** Shared by the HTTP webhooks and Socket Mode: dedupe, workspace filter, identity, routing. */
export function createDispatcher(deps: BotDeps, seen = new SeenEvents(deps.now)): Dispatcher {
  const service: (() => Promise<SnowflakeCredential>) | undefined = serviceCredential(deps.config)
  const membership = deps.membership ?? createMembershipChecker(deps.config, deps.now)
  return {
    async dispatch(m, headers) {
      try {
        if (m.kind === 'event') {
          if (m.body.type !== 'event_callback') return {}
          if (m.body.event_id && !seen.claim(m.body.event_id)) return {}
        }
        const { teamId, userId, userTeam } = who(m)
        if (!teamId || (deps.config.teamId && teamId !== deps.config.teamId)) return {}
        const install = await deps.installations.get(teamId)
        if (!install) return {}
        // Uninstall/revoke events carry no user and need no Snowflake identity.
        const identity = userId ? await turnIdentity(deps.config, headers, service) : { kind: 'sign-in' as const }
        const caller: Caller = {
          teamId,
          userId: userId ?? '',
          identity,
          botToken: install.botToken,
          botUserId: install.botUserId ?? deps.config.botUserId,
        }
        const gate: Gate = { m, caller, membership, external: Boolean(userTeam && userTeam !== teamId) }
        if (m.kind === 'event') return gated(deps, handleEvent(deps, caller, m.body), teamId, m.body.event_id, gate)
        if (m.kind === 'command') return gated(deps, handleCommand(deps, caller, m.body), teamId, undefined, gate)
        return gated(deps, handleInteraction(deps, caller, m.body), teamId, undefined, gate)
      } catch (e) {
        console.error(`[slack] dispatch failed: ${errMsg(e)}`)
        return {}
      }
    },
  }
}
