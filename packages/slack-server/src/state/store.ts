// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import type { ClaimKv } from '@snowflake-agents-embed/cortex-server/snowflake/sql-kv'

/** The Cortex side of a Slack thread: the thread id and the last assistant message to chain from. */
export interface ThreadLink {
  threadId: number
  parentMessageId: number
  agentFqn?: string
}

/** A flat string KV with claims. The table store (SqlKv) and the memory store both implement it. */
export type KvStore = ClaimKv

export interface StateStore {
  getUserAgent(teamId: string, userId: string): Promise<string | undefined>
  setUserAgent(teamId: string, userId: string, fqn: string | undefined): Promise<void>
  getChannelAgent(teamId: string, channelId: string): Promise<string | undefined>
  setChannelAgent(teamId: string, channelId: string, fqn: string | undefined): Promise<void>
  getThread(teamId: string, channelId: string, threadTs: string): Promise<ThreadLink | undefined>
  setThread(teamId: string, channelId: string, threadTs: string, link: ThreadLink): Promise<void>
  /**
   * The kinds a conversation opted into under the admin ceiling: `*` for all, a CSV, or undefined
   * (not opted in). `scope` is `channel:<id>` or, for a DM, `user:<id>`.
   */
  getWriteback(teamId: string, scope: string): Promise<string | undefined>
  setWriteback(teamId: string, scope: string, kinds: string | undefined): Promise<void>
  /** True for exactly one caller (across replicas with the table store) until `ttlS` passes. */
  claim(key: string, ttlS: number): Promise<boolean>
}

const AGENT_CACHE_MS = 60_000

function parseThread(raw: string | undefined): ThreadLink | undefined {
  if (!raw) return undefined
  try {
    const v = JSON.parse(raw) as Partial<ThreadLink>
    if (!Number.isSafeInteger(v.threadId) || !Number.isSafeInteger(v.parentMessageId)) return undefined
    return {
      threadId: v.threadId!,
      parentMessageId: v.parentMessageId!,
      ...(typeof v.agentFqn === 'string' ? { agentFqn: v.agentFqn } : {}),
    }
  } catch {
    return undefined
  }
}

/**
 * Typed state over a KvStore. Agent choices are cached briefly in-process (they are read on every
 * turn and change rarely); thread links are not, since another replica may have advanced the chain.
 */
export function createStateStore(kv: KvStore, now: () => number = Date.now): StateStore {
  const cache = new Map<string, { value: string | undefined; expiresAt: number }>()

  async function cachedGet(key: string): Promise<string | undefined> {
    const hit = cache.get(key)
    if (hit && hit.expiresAt > now()) return hit.value
    const value = await kv.get(key)
    cache.set(key, { value, expiresAt: now() + AGENT_CACHE_MS })
    if (cache.size > 5000) cache.delete(cache.keys().next().value as string)
    return value
  }
  async function cachedSet(key: string, value: string | undefined): Promise<void> {
    await kv.set(key, value)
    cache.set(key, { value, expiresAt: now() + AGENT_CACHE_MS })
  }

  return {
    getUserAgent: (t, u) => cachedGet(`agent:user:${t}:${u}`),
    setUserAgent: (t, u, fqn) => cachedSet(`agent:user:${t}:${u}`, fqn),
    getChannelAgent: (t, c) => cachedGet(`agent:channel:${t}:${c}`),
    setChannelAgent: (t, c, fqn) => cachedSet(`agent:channel:${t}:${c}`, fqn),
    getThread: async (t, c, ts) => parseThread(await kv.get(`thread:${t}:${c}:${ts}`)),
    setThread: (t, c, ts, link) => kv.set(`thread:${t}:${c}:${ts}`, JSON.stringify(link)),
    getWriteback: (t, scope) => cachedGet(`writeback:${t}:${scope}`),
    setWriteback: (t, scope, kinds) => cachedSet(`writeback:${t}:${scope}`, kinds),
    claim: (key, ttlS) => kv.claim(`claim:${key}`, ttlS),
  }
}
