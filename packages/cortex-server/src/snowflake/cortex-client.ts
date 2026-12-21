// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { buildAgentRunUrl, type CortexAgentRef } from './agent-ref.js'
import { snowflakeBase, snowflakeHeaders, type SnowflakeCredential } from './credential.js'

// The request shapes for the Cortex REST calls more than one caller makes (the HTTP routes
// and the Teams bot). Callers own fetch, timeouts and response handling.

export function cortexThreadsUrl(account: string): string {
  return `${snowflakeBase(account)}/api/v2/cortex/threads`
}

/** POST init for creating a thread. origin_application is always the caller-supplied host tag. */
export function createThreadRequest(
  cred: SnowflakeCredential,
  originApp: string,
  threadName?: string,
): RequestInit {
  return {
    method: 'POST',
    headers: snowflakeHeaders(cred),
    body: JSON.stringify({ origin_application: originApp, ...(threadName !== undefined ? { thread_name: threadName } : {}) }),
  }
}

/** Parses a create-thread response into a positive thread id, or undefined. */
export function threadIdFrom(data: unknown): number | undefined {
  const d = (data ?? {}) as { thread_id?: unknown; id?: unknown }
  const id = Number(d.thread_id ?? d.id)
  return Number.isSafeInteger(id) && id > 0 ? id : undefined
}

/** URL and streaming POST init for an agent :run. `body` is the already-filtered Cortex body. */
export function agentRunRequest(
  account: string,
  agent: CortexAgentRef,
  cred: SnowflakeCredential,
  body: Record<string, unknown>,
): { url: string; init: RequestInit } {
  return {
    url: buildAgentRunUrl(account, agent),
    init: {
      method: 'POST',
      headers: snowflakeHeaders(cred, 'text/event-stream'),
      body: JSON.stringify({ ...body, stream: true }),
    },
  }
}
