// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { getSampleQuestions } from '@snowflake-agents-embed/cortex-server/snowflake/agent-details'
import { escapeMrkdwn, type Block } from '../render/blocks.js'
import { snapshotFromUrl, type ShareSnapshot } from '../share.js'
import { authorizeAgent, pickAgent } from './agents.js'
import { credentialOf, errMsg, text, type Ack, type BotDeps, type Caller } from './deps.js'
import { publishHome, sendSignIn } from './home.js'
import { DM_CHAIN, runTurn } from './turn.js'

const MAX_PROMPTS = 4
const PROMPT_TITLE_MAX = 75
const UNFURL_ANSWER_MAX = 600

export interface SlackEvent {
  type?: string
  subtype?: string
  user?: string
  /** Slack Connect: the user's own team, when it differs from the workspace's. */
  user_team?: string
  bot_id?: string
  text?: string
  channel?: string
  channel_type?: string
  ts?: string
  thread_ts?: string
  tab?: string
  message_ts?: string
  unfurl_id?: string
  source?: string
  links?: { url?: string }[]
  assistant_thread?: { user_id?: string; channel_id?: string; thread_ts?: string }
  tokens?: { bot?: string[] }
}

export interface EventCallback {
  type?: string
  team_id?: string
  event_id?: string
  event?: SlackEvent
}

/** The acting user. `assistant_thread_started` carries it on the thread, not on the event. */
export function eventUser(body: EventCallback): string | undefined {
  const e = body.event
  return e?.user ?? e?.assistant_thread?.user_id
}

/** A human message (not a bot, not an edit/join/etc. subtype, not ourselves). */
function fromHuman(e: SlackEvent, botUserId?: string): boolean {
  return !e.bot_id && !e.subtype && Boolean(e.user) && e.user !== botUserId
}

function stripMention(raw: string, botUserId?: string): string {
  const re = botUserId ? new RegExp(`<@${botUserId}(\\|[^>]*)?>`, 'g') : /^\s*<@[A-Z0-9]+(\|[^>]*)?>/
  return raw.replace(re, ' ').replace(/\s+/g, ' ').trim()
}

async function answer(deps: BotDeps, caller: Caller, e: SlackEvent, question: string, personal: boolean): Promise<void> {
  const channel = e.channel!
  const cred = credentialOf(caller)
  // A top-level DM continues the DM chain; anything else lives in its Slack thread.
  const threadTs = personal ? e.thread_ts : (e.thread_ts ?? e.ts)
  if (!cred) return sendSignIn(deps, caller, channel, threadTs)
  if (!question) {
    await deps.slack(caller.botToken).call('chat.postMessage', {
      channel,
      ...(threadTs ? { thread_ts: threadTs } : {}),
      text: 'Ask me a question about your data.',
    })
    return
  }
  await runTurn(deps, {
    caller,
    cred,
    channel,
    threadTs,
    chainKey: threadTs ?? DM_CHAIN,
    question,
    personal,
    assistant: personal && Boolean(threadTs),
  })
}

async function suggestPrompts(deps: BotDeps, caller: Caller, channel: string, threadTs: string): Promise<void> {
  const cred = credentialOf(caller)
  if (!cred) return sendSignIn(deps, caller, channel, threadTs)
  const fqn = await pickAgent(deps, { teamId: caller.teamId, channelId: channel, userId: caller.userId, personal: true })
  const agent = authorizeAgent(deps, fqn)
  if (!agent.ok) return
  let questions: string[] = []
  try {
    questions = await getSampleQuestions(deps.config.snowflakeAccount, cred, agent.fqn)
  } catch (e) {
    console.warn(`[slack] sample questions failed: ${errMsg(e)}`)
  }
  if (!questions.length) return
  const prompts = questions.slice(0, MAX_PROMPTS).map((q) => ({ title: q.slice(0, PROMPT_TITLE_MAX), message: q }))
  await deps.slack(caller.botToken).call('assistant.threads.setSuggestedPrompts', { channel_id: channel, thread_ts: threadTs, prompts })
}

function unfurlBlocks(s: ShareSnapshot): Block[] {
  const blocks: Block[] = []
  if (s.title) blocks.push(text(`*${escapeMrkdwn(s.title.slice(0, 200))}*`))
  if (s.question) blocks.push(text(`*Q:* ${escapeMrkdwn(s.question.slice(0, 300))}`))
  if (s.answer) {
    const a = s.answer.length > UNFURL_ANSWER_MAX ? `${s.answer.slice(0, UNFURL_ANSWER_MAX - 1)}…` : s.answer
    blocks.push(text(escapeMrkdwn(a)))
  }
  return blocks
}

async function unfurl(deps: BotDeps, caller: Caller, e: SlackEvent): Promise<void> {
  const unfurls: Record<string, { blocks: Block[] }> = {}
  for (const l of e.links ?? []) {
    const snap = l.url ? snapshotFromUrl(l.url, deps.config.edgePublicUrl, deps.config.shareSigningSecret) : undefined
    if (snap && l.url) unfurls[l.url] = { blocks: unfurlBlocks(snap) }
  }
  if (!Object.keys(unfurls).length) return
  const target = e.unfurl_id && e.source ? { unfurl_id: e.unfurl_id, source: e.source } : { channel: e.channel, ts: e.message_ts }
  await deps.slack(caller.botToken).call('chat.unfurl', { ...target, unfurls })
}

/** Events API callbacks. The ack is always empty; the answer is posted from `work`. */
export function handleEvent(deps: BotDeps, caller: Caller, body: EventCallback): Ack {
  const e = body.event
  if (!e?.type) return {}
  switch (e.type) {
    case 'app_mention':
      if (e.bot_id || !e.channel || !e.user) return {}
      return { work: () => answer(deps, caller, e, stripMention(e.text ?? '', caller.botUserId), false) }
    case 'message':
      if (e.channel_type !== 'im' || !e.channel || !fromHuman(e, caller.botUserId)) return {}
      return { work: () => answer(deps, caller, e, (e.text ?? '').trim(), true) }
    case 'assistant_thread_started': {
      const t = e.assistant_thread
      if (!t?.channel_id || !t.thread_ts) return {}
      return { work: () => suggestPrompts(deps, caller, t.channel_id!, t.thread_ts!) }
    }
    case 'app_home_opened':
      if (e.tab && e.tab !== 'home') return {}
      return { work: () => publishHome(deps, caller) }
    case 'link_shared':
      return { work: () => unfurl(deps, caller, e) }
    case 'tokens_revoked':
      // Only the bot token matters; the app holds no user tokens.
      if (!e.tokens?.bot?.length) return {}
      return { work: () => deps.installations.revoke(caller.teamId) }
    case 'app_uninstalled':
      return { work: () => deps.installations.revoke(caller.teamId) }
    default:
      return {}
  }
}
