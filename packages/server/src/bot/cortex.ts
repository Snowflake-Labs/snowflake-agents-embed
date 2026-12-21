// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import type { CortexAgentRef } from '@snowflake-agents-embed/cortex-server/snowflake/agent-ref'
import { parseSseStream, type AgentEvent } from '@snowflake-agents-embed/chat-core/api/sseParser'
import type { SnowflakeTokenType } from '@snowflake-agents-embed/cortex-server/snowflake/credential'
import {
  agentRunRequest,
  cortexThreadsUrl,
  createThreadRequest,
  threadIdFrom,
} from '@snowflake-agents-embed/cortex-server/snowflake/cortex-client'

export type { CortexAgentRef, AgentEvent }

export interface CortexAgentOptions {
  agent: CortexAgentRef
  query: string
  snowflakeToken: string
  snowflakeAccount: string
  tokenType?: SnowflakeTokenType
  threadId?: number
  parentMessageId?: number
  timeoutMs?: number
}

/**
 * Streams a Cortex agent run incrementally over SSE, reusing chat-core's `parseSseStream`/
 * `parseSseEvent` instead of a second hand-rolled SSE loop - the bot now parses events
 * identically to the tab/ui clients. Replaces the old buffer-then-filter `callCortexAgent`,
 * which discarded everything until the whole response arrived and hit its own 12s timeout on
 * any answer that took longer - the caller (bot/handler.ts) accumulates text and posts/updates
 * the Teams message as events arrive instead of waiting for the end.
 */
export async function* streamCortexAgent(opts: CortexAgentOptions): AsyncGenerator<AgentEvent> {
  const { query, snowflakeToken, snowflakeAccount, tokenType = 'OAUTH', timeoutMs = 55000 } = opts
  // With no thread, omit both: Cortex rejects `0` as a reference to a nonexistent thread. With a
  // thread, parent_message_id is required (400 "cannot be null"), and 0 means the first message
  // of a freshly created thread.
  const run = agentRunRequest(snowflakeAccount, opts.agent, { token: snowflakeToken, tokenType }, {
    ...(opts.threadId
      ? { thread_id: opts.threadId, parent_message_id: opts.parentMessageId ?? 0 }
      : opts.parentMessageId ? { parent_message_id: opts.parentMessageId } : {}),
    messages: [{ role: 'user', content: [{ type: 'text', text: query }] }],
  })

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const res = await fetch(run.url, { ...run.init, signal: controller.signal })
    if (!res.ok) throw new Error(`Cortex Agents API error: ${res.status}`)
    yield* parseSseStream(res)
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Cortex only returns a thread_id on a run that was given one, so a new bot conversation
 * must create its thread first (as the tab does). Best-effort: undefined means "run
 * without a thread" and the deep link falls back to the tab's home.
 */
export async function createCortexThread(opts: {
  snowflakeToken: string
  snowflakeAccount: string
  tokenType?: SnowflakeTokenType
  originApp: string
}): Promise<number | undefined> {
  const { snowflakeToken, snowflakeAccount, tokenType = 'OAUTH', originApp } = opts
  try {
    const res = await fetch(cortexThreadsUrl(snowflakeAccount), {
      ...createThreadRequest({ token: snowflakeToken, tokenType }, originApp),
      signal: AbortSignal.timeout(10000),
    })
    if (!res.ok) {
      console.warn(`[bot] create thread failed: ${res.status}`)
      return undefined
    }
    return threadIdFrom(await res.json())
  } catch (e: unknown) {
    console.warn(`[bot] create thread failed: ${e instanceof Error ? e.message : String(e)}`)
    return undefined
  }
}
