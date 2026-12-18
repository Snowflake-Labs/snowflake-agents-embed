// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { parseSseStream, type AgentEvent } from '@snowflake-agents-embed/chat-core/api/sseParser'
import type { CortexAgentRef } from '@snowflake-agents-embed/cortex-server/snowflake/agent-ref'
import type { SnowflakeCredential } from '@snowflake-agents-embed/cortex-server/snowflake/credential'
import {
  agentRunRequest,
  cortexThreadsUrl,
  createThreadRequest,
  threadIdFrom,
} from '@snowflake-agents-embed/cortex-server/snowflake/cortex-client'

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>

export const ORIGIN_APP = 'agents_jira'
const CREATE_THREAD_TIMEOUT_MS = 10_000
const STALL_MS = 60_000

export interface RunOptions {
  account: string
  agent: CortexAgentRef
  cred: SnowflakeCredential
  query: string
  threadId?: number
  parentMessageId?: number
  signal?: AbortSignal
  fetch?: FetchLike
}

export class CortexRunError extends Error {
  constructor(readonly status: number) {
    super(`Cortex Agents API error: ${status}`)
    this.name = 'CortexRunError'
  }
}

/** Streams one agent run. With a thread, parent_message_id is required (0 = first turn). */
export async function* streamAgentRun(opts: RunOptions): AsyncGenerator<AgentEvent> {
  const run = agentRunRequest(opts.account, opts.agent, opts.cred, {
    ...(opts.threadId ? { thread_id: opts.threadId, parent_message_id: opts.parentMessageId ?? 0 } : {}),
    messages: [{ role: 'user', content: [{ type: 'text', text: opts.query }] }],
  })
  const doFetch = opts.fetch ?? ((i, init) => fetch(i, init))
  const res = await doFetch(run.url, { ...run.init, ...(opts.signal ? { signal: opts.signal } : {}) })
  if (!res.ok) {
    await res.body?.cancel().catch(() => {})
    throw new CortexRunError(res.status)
  }
  yield* parseSseStream(res, { stallTimeoutMs: STALL_MS })
}

/** Best-effort: undefined means run without a thread (no follow-up chaining, no deep link). */
export async function createThread(account: string, cred: SnowflakeCredential, fetchImpl?: FetchLike): Promise<number | undefined> {
  const doFetch = fetchImpl ?? ((i, init) => fetch(i, init))
  try {
    const res = await doFetch(cortexThreadsUrl(account), {
      ...createThreadRequest(cred, ORIGIN_APP),
      signal: AbortSignal.timeout(CREATE_THREAD_TIMEOUT_MS),
    })
    if (!res.ok) {
      console.warn(`[jira] create thread failed: ${res.status}`)
      return undefined
    }
    return threadIdFrom(await res.json())
  } catch (e) {
    console.warn(`[jira] create thread failed: ${e instanceof Error ? e.message : String(e)}`)
    return undefined
  }
}
