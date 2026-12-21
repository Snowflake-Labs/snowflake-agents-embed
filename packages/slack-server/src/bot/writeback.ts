// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
//
// `slack-action` write-back. The agent emits fenced JSON; the server strips it from the answer,
// checks it against the admin ceiling (SLACK_ALLOW_WRITEBACK, SLACK_WRITEBACK_KINDS) and the
// conversation's own opt-in, then runs each allowed action once. Default deny at every level.
import {
  extractWritebackFences,
  parseWritebackFence,
  type WritebackAction,
} from '@snowflake-agents-embed/chat-core/writeback/fence'
import { WRITEBACK_KINDS, type WritebackKind } from '../config.js'
import { escapeMrkdwn, type WritebackResult } from '../render/blocks.js'
import { slackErrorCode, type SlackClient } from '../slack/web-api.js'
import { errMsg, type BotDeps, type Caller } from './deps.js'

export const FENCE_LANGUAGE = 'slack-action'
/** One claim per action, long enough to outlive any Slack or Cortex retry of the same answer. */
export const WRITEBACK_CLAIM_TTL_S = 24 * 3600
export const TEXT_MAX = 3000
const TITLE_MAX = 120
const CANVAS_MAX = 50_000
const LABEL_MAX = 75
const URL_MAX = 3000
const MAX_SCHEDULE_S = 120 * 24 * 3600
const MIN_SCHEDULE_S = 60

export type SlackAction =
  | { action: 'postMessage'; channel?: string; text: string }
  | { action: 'scheduleMessage'; channel?: string; text: string; postAt: number }
  | { action: 'createCanvas'; title: string; markdown: string }
  | { action: 'openUrl'; url: string; label: string }

/** Where the answer was posted; actions without a channel target this conversation. */
export interface WritebackContext {
  caller: Caller
  channel: string
  threadTs?: string
  /** Stable per agent answer, so a retried turn cannot run the same action twice. */
  answerKey: string
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

/** The conversation's opt-in scope: a DM (or assistant pane) is the user's, else the channel's. */
export function writebackScope(caller: Caller, channel: string): string {
  return channel.startsWith('D') ? `user:${caller.userId}` : `channel:${channel}`
}

/** Admin ceiling ∩ the conversation's setting (`*` for every ceiling kind). Unset means none. */
export async function effectiveKinds(deps: BotDeps, caller: Caller, channel: string): Promise<WritebackKind[]> {
  const ceiling = deps.config.writeback
  if (!ceiling.allowWriteback || !ceiling.writebackKinds.length) return []
  const setting = await deps.state.getWriteback(caller.teamId, writebackScope(caller, channel))
  if (!setting) return []
  const chosen = setting === '*' ? ceiling.writebackKinds : setting.split(',')
  return WRITEBACK_KINDS.filter((k) => ceiling.writebackKinds.includes(k) && chosen.includes(k))
}

/** The Home tab toggle: undefined when the ceiling allows nothing, else this user's DM setting. */
export async function dmWritebackState(deps: BotDeps, caller: Caller): Promise<{ on: boolean; kinds: WritebackKind[] } | undefined> {
  const ceiling = deps.config.writeback
  if (!ceiling.allowWriteback || !ceiling.writebackKinds.length) return undefined
  const kinds = await effectiveKinds(deps, caller, 'D')
  return { on: kinds.length > 0, kinds: kinds.length ? kinds : WRITEBACK_KINDS.filter((k) => ceiling.writebackKinds.includes(k)) }
}

/** Parses a `/snowflake writeback` argument into the stored setting; undefined turns it off. */
export function parseWritebackSetting(arg: string): { ok: true; value?: string } | { ok: false; error: string } {
  const a = arg.trim()
  if (!a || a === 'off' || a === 'none') return { ok: true }
  if (a === 'all' || a === 'on' || a === '*') return { ok: true, value: '*' }
  const kinds = a.split(/[\s,]+/).filter(Boolean)
  const bad = kinds.filter((k) => !(WRITEBACK_KINDS as readonly string[]).includes(k))
  if (bad.length) return { ok: false, error: `Unknown action ${bad.map((b) => `\`${escapeMrkdwn(b)}\``).join(', ')}. Use ${WRITEBACK_KINDS.join(', ')}, all or off.` }
  return { ok: true, value: [...new Set(kinds)].join(',') }
}

const HINTS: Record<WritebackKind, string> = {
  postMessage: '{"action":"postMessage","text":"...","channel":"<optional channel id>"} (defaults to this conversation)',
  scheduleMessage: '{"action":"scheduleMessage","text":"...","postAt":"<ISO 8601 time, within 120 days>","channel":"<optional channel id>"}',
  createCanvas: '{"action":"createCanvas","title":"...","markdown":"..."} (shared with the asker only)',
  openUrl: '{"action":"openUrl","url":"https://...","label":"..."}',
}

/** The line the agent sees ahead of the question when this conversation allows any action. */
export function writebackPreamble(kinds: readonly WritebackKind[]): string | undefined {
  if (!kinds.length) return undefined
  return [
    `[Slack actions] To act in Slack, emit one fenced block with language ${FENCE_LANGUAGE} containing JSON:`,
    ...kinds.map((k) => `- ${k}: ${HINTS[k]}`),
    'The app applies each block and shows the result itself, so never say an action was done.',
  ].join('\n')
}

function parsePostAt(v: unknown, nowS: number): number | string {
  const t = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? (/^\d+$/.test(v.trim()) ? Number(v) : Date.parse(v) / 1000) : NaN
  if (!Number.isFinite(t)) return 'postAt must be an ISO 8601 time or Unix seconds.'
  const s = Math.floor(t)
  if (s < nowS + MIN_SCHEDULE_S) return 'postAt must be at least a minute in the future.'
  if (s > nowS + MAX_SCHEDULE_S) return 'postAt must be within 120 days.'
  return s
}

function channelOf(v: unknown): string | undefined | false {
  const c = str(v).replace(/^<#([A-Z0-9]+)(\|[^>]*)?>$/, '$1')
  if (!c) return undefined
  return /^[CGD][A-Z0-9]{2,20}$/.test(c) ? c : false
}

/** Per-kind field validation for parseWritebackFence. */
export function normalizeSlackAction(raw: Record<string, unknown>, kind: string, nowS: number): SlackAction | string {
  switch (kind) {
    case 'postMessage':
    case 'scheduleMessage': {
      const text = str(raw.text)
      if (!text) return 'text is required.'
      if (text.length > TEXT_MAX) return `text must be ${TEXT_MAX} characters or fewer.`
      const channel = channelOf(raw.channel)
      if (channel === false) return 'channel must be a channel id (C…).'
      const base = { text, ...(channel ? { channel } : {}) }
      if (kind === 'postMessage') return { action: kind, ...base }
      const postAt = parsePostAt(raw.postAt ?? raw.post_at, nowS)
      return typeof postAt === 'string' ? postAt : { action: kind, ...base, postAt }
    }
    case 'createCanvas': {
      const title = str(raw.title)
      const markdown = str(raw.markdown)
      if (!title || !markdown) return 'title and markdown are required.'
      if (title.length > TITLE_MAX || markdown.length > CANVAS_MAX) return 'The canvas is too large.'
      return { action: kind, title, markdown }
    }
    case 'openUrl': {
      const url = str(raw.url)
      let u: URL
      try {
        u = new URL(url)
      } catch {
        return 'url must be an https URL.'
      }
      if (u.protocol !== 'https:' || u.username || u.password || url.length > URL_MAX) return 'url must be an https URL.'
      return { action: kind, url: u.toString(), label: str(raw.label).slice(0, LABEL_MAX) || u.hostname }
    }
    default:
      return 'Unsupported action.'
  }
}

/** A channel other than this conversation must be on SLACK_WRITEBACK_CHANNELS (and the bot a member). */
function targetOf(deps: BotDeps, ctx: WritebackContext, channel: string | undefined): { channel: string; threadTs?: string } | string {
  if (!channel || channel === ctx.channel) return { channel: ctx.channel, ...(ctx.threadTs ? { threadTs: ctx.threadTs } : {}) }
  if (!deps.config.writebackChannels.includes(channel)) return `<#${channel}> is not on the write-back channel list.`
  return { channel }
}

function requestedBy(ctx: WritebackContext) {
  return [{ type: 'context', elements: [{ type: 'mrkdwn', text: `Posted by Snowflake Agents for <@${ctx.caller.userId}>` }] }]
}

async function execute(deps: BotDeps, slack: SlackClient, ctx: WritebackContext, a: SlackAction): Promise<WritebackResult> {
  switch (a.action) {
    case 'postMessage': {
      const t = targetOf(deps, ctx, a.channel)
      if (typeof t === 'string') return { kind: a.action, ok: false, message: t }
      const text = escapeMrkdwn(a.text)
      await slack.call('chat.postMessage', {
        channel: t.channel,
        ...(t.threadTs ? { thread_ts: t.threadTs } : {}),
        text,
        blocks: [{ type: 'section', text: { type: 'mrkdwn', text } }, ...requestedBy(ctx)],
        unfurl_links: false,
        unfurl_media: false,
      })
      return { kind: a.action, ok: true, message: t.channel === ctx.channel ? 'Posted the message here.' : `Posted the message to <#${t.channel}>.` }
    }
    case 'scheduleMessage': {
      const t = targetOf(deps, ctx, a.channel)
      if (typeof t === 'string') return { kind: a.action, ok: false, message: t }
      const text = escapeMrkdwn(a.text)
      await slack.call('chat.scheduleMessage', {
        channel: t.channel,
        ...(t.threadTs ? { thread_ts: t.threadTs } : {}),
        post_at: a.postAt,
        text,
        blocks: [{ type: 'section', text: { type: 'mrkdwn', text } }, ...requestedBy(ctx)],
      })
      const when = `<!date^${a.postAt}^{date_short_pretty} at {time}|${new Date(a.postAt * 1000).toISOString()}>`
      return { kind: a.action, ok: true, message: `Scheduled the message for ${when}${t.channel === ctx.channel ? '' : ` in <#${t.channel}>`}.` }
    }
    case 'createCanvas': {
      const r = await slack.call<{ canvas_id?: string }>('canvases.create', {
        title: a.title,
        document_content: { type: 'markdown', markdown: a.markdown },
      })
      if (!r.canvas_id) return { kind: a.action, ok: false, message: 'Slack did not return the canvas.' }
      // A standalone canvas is private to the bot until shared; share it with the asker only.
      await slack.call('canvases.access.set', { canvas_id: r.canvas_id, access_level: 'write', user_ids: [ctx.caller.userId] })
      return {
        kind: a.action,
        ok: true,
        message: `Created the canvas *${escapeMrkdwn(a.title)}*.`,
        url: `https://app.slack.com/docs/${ctx.caller.teamId}/${r.canvas_id}`,
        label: 'Open canvas',
      }
    }
    case 'openUrl':
      return { kind: a.action, ok: true, message: '', url: a.url, label: a.label }
  }
}

const SLACK_ERROR_COPY: Record<string, string> = {
  not_in_channel: 'I am not a member of that channel.',
  channel_not_found: 'I cannot see that channel.',
  missing_scope: 'The Slack app is missing the scope for this action; ask your admin to reinstall it.',
  time_in_past: 'That time is in the past.',
  time_too_far: 'That time is too far in the future.',
  restricted_action: 'A workspace setting does not allow this.',
}

/**
 * Pulls `slack-action` blocks out of `markdown` and runs each allowed one once. Returns the text
 * without the blocks and one result per block (applied, or why not).
 */
export async function applyWriteback(
  deps: BotDeps,
  ctx: WritebackContext,
  markdown: string,
  kinds: readonly WritebackKind[],
): Promise<{ text: string; results: WritebackResult[] }> {
  const { bodies, text } = extractWritebackFences(markdown, FENCE_LANGUAGE)
  if (!bodies.length) return { text: markdown, results: [] }
  const slack = deps.slack(ctx.caller.botToken)
  const nowS = Math.floor((deps.now ?? Date.now)() / 1000)
  const ceiling = { allowSummaryData: false, maxSummaryRows: 0, ...deps.config.writeback }
  const results: WritebackResult[] = []
  for (const [i, body] of bodies.entries()) {
    const parsed = parseWritebackFence<WritebackAction>(
      body,
      { fenceLanguage: FENCE_LANGUAGE, kinds: WRITEBACK_KINDS, normalize: (raw, kind) => normalizeSlackAction(raw, kind, nowS) as WritebackAction | string },
      ceiling,
      kinds,
    )
    const kind = parsed.ok ? parsed.action.action : (/"action"\s*:\s*"(\w{1,40})"/.exec(body)?.[1] ?? 'action')
    if (!parsed.ok) {
      results.push({ kind, ok: false, message: kinds.length ? parsed.error : 'Write-back is not turned on for this conversation.' })
      continue
    }
    const action = parsed.action as unknown as SlackAction
    if (action.action !== 'openUrl' && !(await deps.state.claim(`wb:${ctx.caller.teamId}:${ctx.channel}:${ctx.answerKey}:${i}`, WRITEBACK_CLAIM_TTL_S))) {
      results.push({ kind, ok: false, message: 'Already applied.' })
      continue
    }
    try {
      results.push(await execute(deps, slack, ctx, action))
      console.info(`[slack] write-back ${kind} applied team=${ctx.caller.teamId} user=${ctx.caller.userId}`)
    } catch (e) {
      const code = slackErrorCode(e)
      console.warn(`[slack] write-back ${kind} failed: ${errMsg(e)}`)
      results.push({ kind, ok: false, message: (code && SLACK_ERROR_COPY[code]) || 'Slack rejected the action.' })
    }
  }
  return { text, results }
}

/**
 * The part of a still-streaming answer that is safe to show: everything before the first
 * `slack-action` fence, holding back a trailing line that may yet open one. Spacing is collapsed the
 * way extractWritebackFences does, so the finished text still starts with what was streamed.
 */
export function visibleText(full: string): string {
  const open = new RegExp(`(^|\\n)[ \\t]*(\`{3,}|~{3,})[ \\t]*${FENCE_LANGUAGE}`).exec(full)
  let t = open ? full.slice(0, open.index) : full
  const tail = t.slice(t.lastIndexOf('\n') + 1).trim()
  const m = /^(`+|~+)([a-z-]*)$/.exec(tail)
  if (m && FENCE_LANGUAGE.startsWith(m[2] ?? '')) t = t.slice(0, t.length - t.slice(t.lastIndexOf('\n') + 1).length)
  return t.replace(/\n{3,}/g, '\n\n').trim()
}
