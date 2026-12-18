// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Who may use the bot: full members of SLACK_TEAM_ID only. Guests (is_restricted, is_ultra_restricted)
// need SLACK_ALLOW_GUESTS=1, and people from another organization (Slack Connect: their team_id differs,
// or is_stranger) need SLACK_ALLOW_EXTERNAL_USERS=1. In the service modes everyone shares one Snowflake
// identity, so this is the only gate between a guest and that identity. users.info is cached briefly;
// a failed lookup refuses (fail closed) and is not cached.
import type { Config } from '../config.js'
import type { SlackClient } from '../slack/web-api.js'

export type Membership = 'member' | 'guest' | 'external' | 'unknown'

export const NOT_A_MEMBER_COPY =
  "Sorry, this Snowflake agent is available only to full members of this workspace. Guests and people from other organizations can't use it. Ask a workspace admin if you need access."

const TTL_MS = 10 * 60_000
const CACHE_MAX = 5000

export interface SlackUser {
  team_id?: string
  is_restricted?: boolean
  is_ultra_restricted?: boolean
  is_stranger?: boolean
  is_bot?: boolean
  deleted?: boolean
  enterprise_user?: { enterprise_id?: string }
}

/** One users.info answer, judged against the expected team (a T… workspace or an E… org). */
export function classifyUser(user: SlackUser | undefined, expectedTeam: string): Membership {
  if (!user || typeof user.team_id !== 'string' || !user.team_id || user.deleted) return 'unknown'
  const sameOrg = user.team_id === expectedTeam || user.enterprise_user?.enterprise_id === expectedTeam
  if (user.is_stranger || !sameOrg) return 'external'
  if (user.is_restricted || user.is_ultra_restricted) return 'guest'
  return 'member'
}

export function membershipAllowed(m: Membership, config: Pick<Config, 'allowGuests' | 'allowExternalUsers'>): boolean {
  if (m === 'member') return true
  if (m === 'guest') return config.allowGuests
  if (m === 'external') return config.allowExternalUsers
  return false
}

export interface MembershipChecker {
  /** `teamId` is the workspace the request came from; SLACK_TEAM_ID wins when set. */
  check(slack: SlackClient, teamId: string, userId: string): Promise<Membership>
  allowed(slack: SlackClient, teamId: string, userId: string): Promise<boolean>
}

export function createMembershipChecker(config: Config, now: () => number = Date.now): MembershipChecker {
  const cache = new Map<string, { m: Membership; until: number }>()
  async function check(slack: SlackClient, teamId: string, userId: string): Promise<Membership> {
    const expected = config.teamId ?? teamId
    const key = `${expected}:${userId}`
    const hit = cache.get(key)
    if (hit && hit.until > now()) return hit.m
    let m: Membership
    try {
      const r = await slack.call<{ user?: SlackUser }>('users.info', { user: userId })
      m = classifyUser(r.user, expected)
    } catch (e) {
      console.warn(`[slack] users.info failed for membership: ${e instanceof Error ? e.message : String(e)}`)
      return 'unknown'
    }
    if (m !== 'unknown') {
      cache.delete(key)
      cache.set(key, { m, until: now() + TTL_MS })
      while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string)
    }
    return m
  }
  return {
    check,
    allowed: async (slack, teamId, userId) => membershipAllowed(await check(slack, teamId, userId), config),
  }
}
