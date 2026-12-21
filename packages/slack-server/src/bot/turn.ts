// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { mergeCitations, type AgentEvent } from '@snowflake-agents-embed/chat-core/api/sseParser'
import type { VegaLiteSpec } from '@snowflake-agents-embed/chat-core/types'
import type { SnowflakeCredential } from '@snowflake-agents-embed/cortex-server/snowflake/credential'
import { CortexRunError, createThread, streamAgentRun } from '../cortex.js'
import {
  answerBlocks,
  escapeMrkdwn,
  fallbackText,
  markdownBlocks,
  MAX_BLOCKS,
  type Answer,
  type Citation,
  type TableEvent,
} from '../render/blocks.js'
import { slackErrorCode, type SlackClient } from '../slack/web-api.js'
import { authorizeAgent, pickAgent } from './agents.js'
import { errMsg, errorRef, type BotDeps, type Caller } from './deps.js'
import { applyWriteback, effectiveKinds, visibleText, writebackPreamble } from './writeback.js'

export const UPDATE_INTERVAL_MS = 1500
export const TURN_TIMEOUT_MS = 55_000
const MAX_CHARTS = 3
const TITLE_MAX = 80
/** Top-level DM messages share one Cortex chain. */
export const DM_CHAIN = 'dm'
export const TIMEOUT_COPY = 'This is taking longer than expected — open the full app to continue.'
export const failureCopy = (ref: string) => `Something went wrong talking to the agent (ref ${ref}). Try again, or continue in the app.`

/** Folds the agent's event stream into one answer. Text is accumulated per content index. */
export class AnswerAccumulator {
  private readonly byIndex = new Map<number, string>()
  citations: Citation[] = []
  readonly tables: TableEvent[] = []
  readonly charts: VegaLiteSpec[] = []
  suggestions: string[] = []
  threadId?: number
  parentMessageId?: number
  error?: { code?: string; message: string; requestId?: string }
  done = false

  apply(e: AgentEvent): void {
    switch (e.kind) {
      case 'text.delta': {
        const i = e.contentIndex ?? 0
        this.byIndex.set(i, (this.byIndex.get(i) ?? '') + e.text)
        break
      }
      case 'text':
        this.byIndex.set(e.contentIndex ?? 0, e.text)
        if (e.annotations?.length) this.citations = mergeCitations(this.citations, e.annotations)
        break
      case 'annotation':
        this.citations = mergeCitations(this.citations, [e.citation])
        break
      case 'table':
        this.tables.push(e)
        break
      case 'chart':
        this.charts.push(e.spec)
        break
      case 'metadata':
        if (e.threadId) this.threadId = e.threadId
        {
          const parent = e.role === 'assistant' ? e.messageId : e.assistantMessageId
          if (parent) this.parentMessageId = parent
        }
        break
      case 'suggested_queries':
        this.suggestions = e.suggestions
        break
      case 'final':
        if (e.threadId) this.threadId = e.threadId
        if (e.suggestions?.length) this.suggestions = e.suggestions
        if (!this.parentMessageId && e.messageId) this.parentMessageId = e.messageId
        break
      case 'error':
        this.error = { code: e.code, message: e.message, requestId: e.requestId }
        break
      case 'done':
        this.done = true
        break
      default:
        break
    }
  }

  text(): string {
    return [...this.byIndex.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, t]) => t.trim())
      .filter(Boolean)
      .join('\n\n')
  }
}

/** Where an answer is written: a native stream when there is a thread, else post + throttled update. */
interface Writer {
  /** The answer message, once posted or streaming. */
  readonly ts: string
  update(text: string): Promise<void>
  finish(a: Answer): Promise<void>
  fail(message: string): Promise<void>
}

interface WriterTarget {
  channel: string
  threadTs?: string
  teamId: string
  userId: string
}

function throttle(now: () => number) {
  let last = 0
  return () => {
    const t = now()
    if (t - last < UPDATE_INTERVAL_MS) return false
    last = t
    return true
  }
}

async function postAnswer(deps: BotDeps, slack: SlackClient, t: WriterTarget, a: Answer): Promise<void> {
  await slack.call('chat.postMessage', {
    channel: t.channel,
    ...(t.threadTs ? { thread_ts: t.threadTs } : {}),
    text: fallbackText(a.text),
    blocks: answerBlocks(a, deps.config.edgePublicUrl),
  })
}

async function streamWriter(deps: BotDeps, slack: SlackClient, t: WriterTarget, ts: string): Promise<Writer> {
  const due = throttle(deps.now ?? Date.now)
  let sent = ''
  let broken = false
  const suffix = (full: string) => (full.startsWith(sent) ? full.slice(sent.length) : '')
  return {
    ts,
    async update(full) {
      if (broken || !due()) return
      const more = suffix(full)
      if (!more) return
      try {
        await slack.call('chat.appendStream', { channel: t.channel, ts, markdown_text: more })
        sent = full
      } catch (e) {
        broken = true
        console.warn(`[slack] appendStream failed: ${errMsg(e)}`)
      }
    },
    async finish(a) {
      const more = broken ? '' : suffix(a.text)
      try {
        await slack.call('chat.stopStream', {
          channel: t.channel,
          ts,
          ...(more ? { markdown_text: more } : {}),
          blocks: answerBlocks(a, deps.config.edgePublicUrl, { omitText: true }),
        })
        if (!broken) return
      } catch (e) {
        console.warn(`[slack] stopStream failed: ${errMsg(e)}`)
      }
      // The stream broke part-way: post the whole answer as a normal message.
      await postAnswer(deps, slack, t, a)
    },
    async fail(message) {
      try {
        await slack.call('chat.stopStream', { channel: t.channel, ts, markdown_text: `\n\n${message}` })
      } catch {
        await slack.call('chat.postMessage', { channel: t.channel, thread_ts: t.threadTs, text: message })
      }
    },
  }
}

async function updateWriter(deps: BotDeps, slack: SlackClient, t: WriterTarget): Promise<Writer> {
  const due = throttle(deps.now ?? Date.now)
  const posted = await slack.call<{ ts: string }>('chat.postMessage', {
    channel: t.channel,
    ...(t.threadTs ? { thread_ts: t.threadTs } : {}),
    text: '_Thinking…_',
  })
  const ts = posted.ts
  const edit = (args: Record<string, unknown>) => slack.call('chat.update', { channel: t.channel, ts, ...args })
  return {
    ts,
    async update(full) {
      if (!full || !due()) return
      await edit({ text: fallbackText(full), blocks: markdownBlocks(full).slice(0, MAX_BLOCKS) }).catch((e) =>
        console.warn(`[slack] chat.update failed: ${errMsg(e)}`),
      )
    },
    async finish(a) {
      try {
        await edit({ text: fallbackText(a.text), blocks: answerBlocks(a, deps.config.edgePublicUrl) })
      } catch (e) {
        console.warn(`[slack] final chat.update failed: ${errMsg(e)}`)
        await postAnswer(deps, slack, t, a)
      }
    },
    async fail(message) {
      await edit({ text: message, blocks: [] })
    },
  }
}

async function openWriter(deps: BotDeps, slack: SlackClient, t: WriterTarget): Promise<Writer> {
  if (t.threadTs) {
    try {
      const r = await slack.call<{ ts: string }>('chat.startStream', {
        channel: t.channel,
        thread_ts: t.threadTs,
        recipient_team_id: t.teamId,
        recipient_user_id: t.userId,
      })
      return await streamWriter(deps, slack, t, r.ts)
    } catch (e) {
      console.warn(`[slack] startStream unavailable, falling back to chat.update: ${errMsg(e)}`)
    }
  }
  return updateWriter(deps, slack, t)
}

export interface TurnInput {
  caller: Caller
  cred: SnowflakeCredential
  channel: string
  /** Reply in this thread; undefined is a top-level DM (post + update). */
  threadTs?: string
  /** State key for the Cortex chain: the Slack thread ts, or `dm` for top-level DM turns. */
  chainKey: string
  question: string
  /** DM or assistant pane (the user's agent choice); otherwise the channel's. */
  personal: boolean
  /** The assistant pane: set status and, on the first turn, the title. */
  assistant?: boolean
}

function best(p: Promise<unknown>, what: string): Promise<void> {
  return p.then(() => undefined, (e) => console.warn(`[slack] ${what} failed: ${errMsg(e)}`))
}

/** One question to one answer, in Slack, chained onto the Cortex thread behind the Slack thread. */
export async function runTurn(deps: BotDeps, input: TurnInput): Promise<void> {
  const { caller, channel } = input
  const slack = deps.slack(caller.botToken)
  const fqn = await pickAgent(deps, { teamId: caller.teamId, channelId: channel, userId: caller.userId, personal: input.personal })
  const agent = authorizeAgent(deps, fqn)
  if (!agent.ok) {
    await slack.call('chat.postMessage', {
      channel,
      ...(input.threadTs ? { thread_ts: input.threadTs } : {}),
      text: `The agent ${escapeMrkdwn(fqn)} is not available. Choose another with \`/snowflake agents\`.`,
    })
    return
  }

  const prior = await deps.state.getThread(caller.teamId, channel, input.chainKey)
  const link = prior && (!prior.agentFqn || prior.agentFqn.toUpperCase() === agent.fqn.toUpperCase()) ? prior : undefined
  const account = deps.config.snowflakeAccount

  if (input.assistant && input.threadTs) {
    void best(slack.call('assistant.threads.setStatus', { channel_id: channel, thread_ts: input.threadTs, status: 'is thinking…' }), 'setStatus')
    if (!prior) {
      void best(
        slack.call('assistant.threads.setTitle', { channel_id: channel, thread_ts: input.threadTs, title: input.question.slice(0, TITLE_MAX) }),
        'setTitle',
      )
    }
  }

  const kinds = await effectiveKinds(deps, caller, channel)
  const preamble = writebackPreamble(kinds)
  const query = preamble ? `${preamble}\n\n${input.question}` : input.question

  const writer = await openWriter(deps, slack, { channel, threadTs: input.threadTs, teamId: caller.teamId, userId: caller.userId })
  const acc = new AnswerAccumulator()
  const abort = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    abort.abort()
  }, TURN_TIMEOUT_MS)

  const run = async (threadId: number | undefined, parentMessageId: number) => {
    for await (const e of streamAgentRun({ account, agent: agent.ref, cred: input.cred, query, threadId, parentMessageId, signal: abort.signal, fetch: deps.fetch })) {
      acc.apply(e)
      if (e.kind === 'text.delta' || e.kind === 'text') await writer.update(visibleText(acc.text()))
      if (acc.done) break
    }
  }

  let threadId = link?.threadId ?? (await createThread(account, input.cred, deps.fetch))
  try {
    try {
      await run(threadId, link?.parentMessageId ?? 0)
    } catch (e) {
      // A stale chain (another reply advanced the thread) is a 400: start a fresh thread once.
      if (!(e instanceof CortexRunError && e.status === 400 && link)) throw e
      threadId = await createThread(account, input.cred, deps.fetch)
      await run(threadId, 0)
    }
  } catch (e) {
    if (!timedOut) {
      clearTimeout(timer)
      const ref = errorRef()
      console.error(`[slack] turn failed (ref ${ref}): ${errMsg(e)}`)
      const denied = e instanceof CortexRunError && (e.status === 403 || e.status === 404)
      await writer.fail(denied ? `You don't have access to the agent ${escapeMrkdwn(agent.fqn)}. Choose another with \`/snowflake agents\`.` : failureCopy(ref))
      return
    }
  } finally {
    clearTimeout(timer)
  }

  const text = acc.text()
  if (!text && !acc.tables.length && !acc.charts.length) {
    if (timedOut) return writer.fail(TIMEOUT_COPY)
    const ref = acc.error?.requestId ?? errorRef()
    if (acc.error) console.error(`[slack] agent error (ref ${ref}): ${acc.error.code ?? ''} ${acc.error.message}`)
    return writer.fail(failureCopy(ref))
  }

  threadId = acc.threadId ?? threadId
  const wb = await applyWriteback(deps, { caller, channel, threadTs: input.threadTs, answerKey: String(acc.parentMessageId ?? writer.ts) }, text, kinds)
  const answer: Answer = {
    text: wb.text,
    citations: acc.citations,
    tables: acc.tables,
    suggestions: acc.suggestions,
    agentFqn: agent.fqn,
    ...(threadId ? { threadId } : {}),
    ...(timedOut ? { truncated: true } : {}),
    ...(wb.results.length ? { writeback: wb.results } : {}),
  }
  await writer.finish(answer)

  if (threadId && acc.parentMessageId) {
    await best(
      deps.state.setThread(caller.teamId, channel, input.chainKey, { threadId, parentMessageId: acc.parentMessageId, agentFqn: agent.fqn }),
      'save thread link',
    )
  }
  for (const spec of acc.charts.slice(0, MAX_CHARTS)) {
    const chart = await deps.renderChart(spec)
    if (!chart) continue
    await best(
      slack.uploadFile({ channel, threadTs: input.threadTs, filename: 'chart.png', title: chart.title ?? 'Chart', altText: chart.title, bytes: chart.png }),
      'chart upload',
    )
  }
}

/** The bot cannot post here (not a member, or a DM it is not part of). */
export function isNotInChannel(e: unknown): boolean {
  const code = slackErrorCode(e)
  return code === 'not_in_channel' || code === 'channel_not_found'
}

export const NOT_IN_CHANNEL_COPY = 'I am not in this conversation yet. Invite me with `/invite @Snowflake Agents`, then ask again.'

/**
 * Ask from somewhere that may have no thread yet (slash command, suggestion button, shortcut). In
 * a channel the bot posts a public "asked" root and answers in its thread; a top-level DM ask
 * continues the DM chain. Throws the Slack error when the bot cannot post (see isNotInChannel).
 */
export async function ask(
  deps: BotDeps,
  caller: Caller,
  cred: SnowflakeCredential,
  a: { channel: string; question: string; threadTs?: string },
): Promise<void> {
  const personal = a.channel.startsWith('D')
  const base = { caller, cred, channel: a.channel, question: a.question, personal }
  if (a.threadTs) return runTurn(deps, { ...base, threadTs: a.threadTs, chainKey: a.threadTs, assistant: personal })
  if (personal) return runTurn(deps, { ...base, chainKey: DM_CHAIN })
  const root = await deps.slack(caller.botToken).call<{ ts: string }>('chat.postMessage', {
    channel: a.channel,
    text: `<@${caller.userId}> asked: ${escapeMrkdwn(a.question)}`,
  })
  return runTurn(deps, { ...base, threadTs: root.ts, chainKey: root.ts })
}
