// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto'
import type { SnowflakeCredential } from '@snowflake-agents-embed/cortex-server/snowflake/credential'
import type { Config } from '../config.js'
import type { TurnIdentity } from '../lib/auth.js'
import type { RenderedChart } from '../render/chart.js'
import type { Block } from '../render/blocks.js'
import type { VegaLiteSpec } from '@snowflake-agents-embed/chat-core/types'
import type { FetchLike, SlackClient } from '../slack/web-api.js'
import type { InstallationStore } from '../state/installation.js'
import type { MembershipChecker } from './membership.js'
import type { StateStore } from '../state/store.js'

export interface BotDeps {
  config: Config
  state: StateStore
  installations: InstallationStore
  /** A Web API client for one installation's bot token. */
  slack: (botToken: string) => SlackClient
  /** Cortex fetch (tests inject a fake). */
  fetch?: FetchLike
  renderChart: (spec: VegaLiteSpec) => Promise<RenderedChart | undefined>
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  /** Guest and Slack Connect gate (membership.ts); the dispatcher makes one when unset. */
  membership?: MembershipChecker
}

/** What a handler hands back to the transport: the 3 s ack and the work to run after it. */
export interface Ack {
  /** JSON ack body (slash command / interactivity ephemeral replies). */
  body?: Record<string, unknown>
  /** Tell the edge to delete the caller's account link. */
  unlink?: boolean
  work?: () => Promise<void>
}

/** One webhook's caller: who acted, in which workspace, with which Snowflake identity. */
export interface Caller {
  teamId: string
  userId: string
  identity: TurnIdentity
  botToken: string
  botUserId?: string
}

export function credentialOf(caller: Caller): SnowflakeCredential | undefined {
  return caller.identity.kind === 'credential' ? caller.identity.cred : undefined
}

export function text(t: string): Block {
  return { type: 'section', text: { type: 'mrkdwn', text: t } }
}

/** A short correlation id for user-facing failure copy (the log line carries the detail). */
export function errorRef(): string {
  return randomUUID().slice(0, 8)
}

export function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}
