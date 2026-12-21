// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { parseConfig, type Config } from '../config.js'
import type { BotDeps, Caller } from '../bot/deps.js'
import { SlackApiError, type FetchLike, type SlackClient, type UploadFileArgs } from '../slack/web-api.js'
import { EnvInstallationStore } from '../state/installation.js'
import { MemoryKv } from '../state/memory.js'
import { createStateStore } from '../state/store.js'

export const AGENT = 'SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT'
export const SIGNING_SECRET = 'test-signing-secret'
export const EDGE = 'https://edge.example.com'

export const SHARED_SECRET = 'x'.repeat(32)
export const BASE_ENV = {
  SNOWFLAKE_ACCOUNT: 'myorg-myacct',
  SLACK_SHARED_SECRET: SHARED_SECRET,
  SLACK_BOT_TOKEN: 'xoxb-test',
  SLACK_SIGNING_SECRET: SIGNING_SECRET,
  DEFAULT_AGENT_FQN: AGENT,
}
export const PAT_ENV = { ...BASE_ENV, SLACK_AUTH_MODE: 'local-pat', SNOWFLAKE_PAT: 'pat-token' }
export const OAUTH_ENV = { ...BASE_ENV, SLACK_AUTH_MODE: 'snowflake-oauth', EDGE_PUBLIC_URL: EDGE }

export function config(env: Record<string, string> = PAT_ENV): Config {
  return parseConfig(env as NodeJS.ProcessEnv)
}

export interface Call {
  method: string
  args: Record<string, unknown>
}

/** A SlackClient that records every call. `fail` maps a method to an error code. */
export class FakeSlack implements SlackClient {
  calls: Call[] = []
  responses: { url: string; body: Record<string, unknown> }[] = []
  uploads: UploadFileArgs[] = []
  fail: Record<string, string> = {}
  results: Record<string, Record<string, unknown>> = {}
  private n = 0

  async call<T>(method: string, args: Record<string, unknown> = {}): Promise<T> {
    this.calls.push({ method, args })
    const code = this.fail[method]
    if (code) throw new SlackApiError(method, code)
    const ts = `1700000000.${String(++this.n).padStart(6, '0')}`
    // A full member of T1 unless a test says otherwise (the guest / Slack Connect gate reads it).
    const defaults = method === 'users.info' ? { user: { id: args.user, team_id: 'T1' } } : {}
    return { ok: true, ts, ...defaults, ...this.results[method] } as T
  }

  async respond(url: string, body: Record<string, unknown>): Promise<void> {
    this.responses.push({ url, body })
  }

  async uploadFile(a: UploadFileArgs): Promise<string | undefined> {
    this.uploads.push(a)
    return 'F1'
  }

  methods(): string[] {
    return this.calls.map((c) => c.method)
  }

  last(method: string): Record<string, unknown> | undefined {
    return [...this.calls].reverse().find((c) => c.method === method)?.args
  }
}

export function makeDeps(over: Partial<BotDeps> & { cfg?: Config } = {}): BotDeps & { fake: FakeSlack; kv: MemoryKv } {
  const fake = new FakeSlack()
  const kv = new MemoryKv()
  const cfg = over.cfg ?? config()
  return {
    config: cfg,
    state: createStateStore(kv),
    installations: new EnvInstallationStore({ botToken: 'xoxb-test', botUserId: 'UBOT' }),
    slack: () => fake,
    renderChart: async () => undefined,
    fake,
    kv,
    ...over,
  }
}

export function caller(over: Partial<Caller> = {}): Caller {
  return {
    teamId: 'T1',
    userId: 'U1',
    identity: { kind: 'credential', cred: { token: 'tok', tokenType: 'OAUTH' } },
    botToken: 'xoxb-test',
    botUserId: 'UBOT',
    ...over,
  }
}

export const signedOut = (signInUrl?: string): Caller['identity'] => ({ kind: 'sign-in', ...(signInUrl ? { signInUrl } : {}) })

/** An SSE response body in the Cortex wire format. */
export function sse(events: [string, unknown][]): Response {
  const body = events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join('')
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

export const tick = () => new Promise((r) => setTimeout(r, 0))

export type Ev = [string, unknown]
export const answerEvents = (text = 'The answer', extra: Ev[] = []): Ev[] => [
  ['response.text.delta', { text, content_index: 0 }],
  ...extra,
  ['metadata', { metadata: { message_id: 42, role: 'assistant' } }],
  ['response', { thread_id: 7, message_id: 42 }],
  ['done', {}],
]

/** Routes Cortex calls: thread creation returns `threadId`; each run takes the next response. */
export function cortex(runs: (Response | (() => Promise<Response>))[], threadId: number | null = 7) {
  const seen: { url: string; body: Record<string, unknown> }[] = []
  const fetchImpl: FetchLike = async (u, init) => {
    const url = String(u)
    seen.push({ url, body: init?.body ? JSON.parse(String(init.body)) : {} })
    if (url.endsWith('/threads')) return threadId === null ? new Response('', { status: 500 }) : new Response(JSON.stringify({ thread_id: threadId }))
    const next = runs.shift()
    if (!next) throw new Error('unexpected run')
    return typeof next === 'function' ? next() : next
  }
  return { fetchImpl, runs: () => seen.filter((s) => s.url.includes(':run')) }
}
