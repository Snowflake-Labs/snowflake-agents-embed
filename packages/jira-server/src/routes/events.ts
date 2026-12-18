// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// POST /api/jira/events: comment events the edge already verified and filtered (see jira-edge events.ts).
// Trusted only alongside X-Agents-Session. Acks at once (Forge waits 5 s, then retries), claims the
// comment once across replicas, then runs the turn in the background.
import type { Hono } from 'hono'
import type { Config } from '../config.js'
import { fromEdgeHeader } from '../lib/auth.js'
import type { StateStore } from '../state/store.js'
import type { TurnInput } from '../bot/turn.js'

export const EVENTS_PATH = '/api/jira/events'
/** Forge retries for a while; a comment is answered once per day at most. */
const CLAIM_TTL_S = 24 * 3600
const SEEN_MAX = 5000

export type Schedule = (work: () => Promise<void>) => void

export const scheduleInBackground: Schedule = (work) => {
  void work().catch((e) => console.error(`[jira] background work failed: ${e instanceof Error ? e.message : String(e)}`))
}

/** The API base the edge took from the FIT: Atlassian's API host, or loopback for local e2e. */
export function validApiBase(raw: string | undefined, allowTest: boolean): raw is string {
  if (!raw) return false
  try {
    const u = new URL(raw)
    if (allowTest && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) return true
    return u.protocol === 'https:' && u.hostname === 'api.atlassian.com' && !u.username && !u.password
  } catch {
    return false
  }
}

export interface EventsOptions {
  config: Config
  state: StateStore
  runTurn: (input: TurnInput) => Promise<void>
  schedule?: Schedule
}

export function registerJiraEvents(app: Hono, opts: EventsOptions): void {
  const schedule = opts.schedule ?? scheduleInBackground
  const seen = new Set<string>()
  app.post(EVENTS_PATH, async (c) => {
    if (!fromEdgeHeader(c.req.header('X-Agents-Session'), opts.config)) return c.json({ error: 'Unauthorized' }, 401)
    const h = (name: string) => c.req.header(name)?.trim() || undefined
    const input = {
      installation: h('X-Jira-Installation'),
      apiBase: h('X-Jira-Api-Base'),
      appToken: h('X-Jira-App-Token'),
      appAccountId: h('X-Jira-App-Account'),
      accountId: h('X-Jira-Account'),
      issueKey: h('X-Jira-Issue'),
      commentId: h('X-Jira-Comment'),
      userToken: h('X-User-Access-Token'),
      identityFailure: h('X-Jira-Identity-Failure'),
    }
    const { installation, appToken, accountId, issueKey, commentId } = input
    if (!installation || !appToken || !accountId || !issueKey || !commentId || !validApiBase(input.apiBase, opts.config.allowTestJiraApi)) {
      return c.json({ error: 'Bad request' }, 400)
    }
    const key = `${installation}:${commentId}`
    // Both the comment and the mention event arrive for one @mention: the first wins, here and durably.
    if (seen.has(key)) return c.body(null, 200)
    seen.add(key)
    if (seen.size > SEEN_MAX) seen.delete(seen.values().next().value as string)
    schedule(async () => {
      if (!(await opts.state.claim(`comment:${key}`, CLAIM_TTL_S))) return
      await opts.runTurn(input as TurnInput)
    })
    return c.body(null, 200)
  })
}
