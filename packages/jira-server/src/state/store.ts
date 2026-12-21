// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import type { ClaimKv } from '@snowflake-agents-embed/cortex-server/snowflake/sql-kv'

/** The Cortex side of a bot conversation: the thread and the last assistant message to chain from. */
export interface ThreadLink {
  threadId: number
  parentMessageId: number
  agentFqn?: string
}

/** A flat string KV with claims. The table store (SqlKv) and the memory store both implement it. */
export type KvStore = ClaimKv

export interface StateStore {
  /** One conversation per issue and person, so a follow-up comment continues it. */
  getThread(installation: string, issueKey: string, accountId: string): Promise<ThreadLink | undefined>
  setThread(installation: string, issueKey: string, accountId: string, link: ThreadLink): Promise<void>
  /** Threads a JSM portal customer created; the portal identity is shared, so ownership lives here. */
  getPortalThreads(installation: string, accountId: string): Promise<number[]>
  addPortalThread(installation: string, accountId: string, threadId: number): Promise<void>
  /** True for exactly one caller (across replicas with the table store) until `ttlS` passes. */
  claim(key: string, ttlS: number): Promise<boolean>
}

/** Newest kept; an older thread then reads as not owned (safe: 404, the customer starts a new one). */
export const MAX_PORTAL_THREADS = 200

function parseThread(raw: string | undefined): ThreadLink | undefined {
  if (!raw) return undefined
  try {
    const v = JSON.parse(raw) as Partial<ThreadLink>
    if (!Number.isSafeInteger(v.threadId) || !Number.isSafeInteger(v.parentMessageId)) return undefined
    return { threadId: v.threadId!, parentMessageId: v.parentMessageId!, ...(typeof v.agentFqn === 'string' ? { agentFqn: v.agentFqn } : {}) }
  } catch {
    return undefined
  }
}

function parseIds(raw: string | undefined): number[] {
  try {
    const v = JSON.parse(raw ?? '[]') as unknown
    return Array.isArray(v) ? v.filter((n): n is number => Number.isSafeInteger(n)) : []
  } catch {
    return []
  }
}

export function createStateStore(kv: KvStore): StateStore {
  const key = (i: string, issue: string, a: string) => `thread:${i}:${issue}:${a}`
  const portalKey = (i: string, a: string) => `portal:${i}:${a}`
  return {
    getPortalThreads: async (i, a) => parseIds(await kv.get(portalKey(i, a))),
    addPortalThread: async (i, a, id) => {
      const ids = parseIds(await kv.get(portalKey(i, a))).filter((n) => n !== id)
      await kv.set(portalKey(i, a), JSON.stringify([...ids, id].slice(-MAX_PORTAL_THREADS)))
    },
    getThread: async (i, issue, a) => parseThread(await kv.get(key(i, issue, a))),
    setThread: (i, issue, a, link) => kv.set(key(i, issue, a), JSON.stringify(link)),
    claim: (k, ttlS) => kv.claim(`claim:${k}`, ttlS),
  }
}
