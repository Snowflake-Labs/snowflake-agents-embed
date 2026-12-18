// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import type { Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { createSlidingWindow, type SlidingWindow } from '@snowflake-agents-embed/cortex-server/http/sliding-window'
import type { Ack } from '../bot/deps.js'
import { errMsg } from '../bot/deps.js'
import type { Dispatcher, Inbound } from '../bot/dispatch.js'
import { verifySlackSignature } from '../slack/verify.js'

/** Slack payloads (big message_action texts, link_shared lists) can exceed the shared 64 KB cap. */
export const SLACK_MAX_BODY_BYTES = 1024 * 1024
export const SLACK_PREFIX = '/api/slack/'
/** Per workspace, after the signature check. Slack sends bursts from a few shared IPs, so the IP limiter would misfire. */
export const TEAM_LIMIT = { windowMs: 60_000, max: 600 }

export type Schedule = (work: () => Promise<void>) => void

export const scheduleInBackground: Schedule = (work) => {
  void work().catch((e) => console.error(`[slack] background work failed: ${errMsg(e)}`))
}

export interface WebhookOptions {
  signingSecret?: string
  dispatcher: Dispatcher
  schedule?: Schedule
  nowS?: () => number
  teamLimit?: SlidingWindow
}

function teamOf(inbound: Inbound): string {
  const b = inbound.body as { team_id?: unknown; team?: { id?: unknown } }
  const id = typeof b.team_id === 'string' ? b.team_id : typeof b.team?.id === 'string' ? b.team.id : undefined
  return id ?? '-'
}

type Parsed = { inbound: Inbound } | { challenge: string } | undefined

function parse(kind: 'events' | 'commands' | 'interactivity', raw: string): Parsed {
  try {
    if (kind === 'events') {
      const body = JSON.parse(raw) as { type?: string; challenge?: string }
      if (body.type === 'url_verification') return typeof body.challenge === 'string' ? { challenge: body.challenge } : undefined
      return { inbound: { kind: 'event', body } }
    }
    const form = Object.fromEntries(new URLSearchParams(raw))
    if (kind === 'commands') return { inbound: { kind: 'command', body: form } }
    return form.payload ? { inbound: { kind: 'interaction', body: JSON.parse(form.payload) } } : undefined
  } catch {
    return undefined
  }
}

function reply(c: Context, ack: Ack, schedule: Schedule): Response {
  if (ack.work) schedule(ack.work)
  if (ack.unlink) c.header('X-Unlink', '1')
  return ack.body ? c.json(ack.body) : c.body(null, 200)
}

/** POST /api/slack/{events,commands,interactivity}: verify, ack within 3 s, then work. */
export function registerSlackWebhooks(app: Hono, opts: WebhookOptions): void {
  const schedule = opts.schedule ?? scheduleInBackground
  const limit = opts.teamLimit ?? createSlidingWindow(TEAM_LIMIT)
  app.use(`${SLACK_PREFIX}*`, bodyLimit({ maxSize: SLACK_MAX_BODY_BYTES, onError: (c) => c.json({ error: 'Payload too large' }, 413) }))
  for (const kind of ['events', 'commands', 'interactivity'] as const) {
    app.post(`${SLACK_PREFIX}${kind}`, async (c) => {
      // Socket Mode dev runs have no signing secret: the HTTP surface is off.
      if (!opts.signingSecret) return c.json({ error: 'Not found' }, 404)
      const raw = await c.req.text()
      const ok = verifySlackSignature({
        signingSecret: opts.signingSecret,
        timestamp: c.req.header('X-Slack-Request-Timestamp'),
        signature: c.req.header('X-Slack-Signature'),
        rawBody: raw,
        nowS: opts.nowS?.(),
      })
      if (!ok) return c.json({ error: 'Invalid signature' }, 401)
      const parsed = parse(kind, raw)
      if (!parsed) return c.json({ error: 'Bad request' }, 400)
      if ('challenge' in parsed) return c.json({ challenge: parsed.challenge })
      // Over the limit: drop with a 200. A 429 makes Slack retry and adds to the flood.
      if (!limit.take(teamOf(parsed.inbound)).ok) {
        console.warn('[slack] webhook rate limit hit; event dropped')
        return c.body(null, 200)
      }
      const ack = await opts.dispatcher.dispatch(parsed.inbound, c.req.raw.headers)
      return reply(c, ack, schedule)
    })
  }
}
