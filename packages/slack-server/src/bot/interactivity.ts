// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { submitFeedback } from '@snowflake-agents-embed/cortex-server/snowflake/feedback'
import { ACTION, escapeMrkdwn, type Block, type FeedbackRef } from '../render/blocks.js'
import { authorizeAgent } from './agents.js'
import { credentialOf, errMsg, errorRef, type Ack, type BotDeps, type Caller } from './deps.js'
import { publishHome, signInPrompt } from './home.js'
import { ask, isNotInChannel, NOT_IN_CHANNEL_COPY } from './turn.js'

/** The message shortcut's callback id (registered in the app manifest). */
export const ASK_SHORTCUT = 'ask_snowflake'

export interface BlockAction {
  action_id?: string
  value?: string
  selected_option?: { value?: string }
}

export interface InteractionPayload {
  type?: string
  callback_id?: string
  team?: { id?: string }
  user?: { id?: string; team_id?: string }
  channel?: { id?: string }
  container?: { type?: string; channel_id?: string; message_ts?: string; is_ephemeral?: boolean }
  message?: { ts?: string; thread_ts?: string; text?: string }
  view?: { id?: string; type?: string }
  response_url?: string
  actions?: BlockAction[]
}

type Respond = (body: Record<string, unknown>) => Promise<void>

function ephemeral(t: string, blocks?: Block[]): Record<string, unknown> {
  return { response_type: 'ephemeral', replace_original: false, text: t, ...(blocks ? { blocks } : {}) }
}

function parseFeedbackRef(raw: string | undefined): FeedbackRef | undefined {
  try {
    const v = JSON.parse(raw ?? '') as Partial<FeedbackRef>
    if (typeof v.f !== 'string') return undefined
    return { f: v.f, ...(typeof v.t === 'number' && Number.isSafeInteger(v.t) ? { t: v.t } : {}) }
  } catch {
    return undefined
  }
}

/** Where a suggestion click is answered: the source message's thread, or the DM chain. */
function suggestionTarget(p: InteractionPayload): { channel?: string; threadTs?: string } {
  const channel = p.container?.channel_id ?? p.channel?.id
  if (!channel || p.container?.is_ephemeral || p.container?.type === 'view') return { channel }
  if (channel.startsWith('D') && !p.message?.thread_ts) return { channel }
  return { channel, threadTs: p.message?.thread_ts ?? p.message?.ts }
}

async function askAndReport(deps: BotDeps, caller: Caller, respond: Respond, a: Parameters<typeof ask>[3]): Promise<void> {
  try {
    await ask(deps, caller, credentialOf(caller)!, a)
  } catch (e) {
    if (isNotInChannel(e)) return respond(ephemeral(NOT_IN_CHANNEL_COPY))
    const ref = errorRef()
    console.error(`[slack] interaction ask failed (ref ${ref}): ${errMsg(e)}`)
    await respond(ephemeral(`Something went wrong (ref ${ref}). Try again.`))
  }
}

async function feedback(deps: BotDeps, caller: Caller, respond: Respond, a: BlockAction): Promise<void> {
  const ref = parseFeedbackRef(a.value)
  const agent = ref ? authorizeAgent(deps, ref.f) : undefined
  if (!ref || !agent?.ok) return respond(ephemeral('That feedback could not be recorded.'))
  const r = await submitFeedback(deps.config.snowflakeAccount, credentialOf(caller)!, agent.fqn, {
    positive: a.action_id === ACTION.feedbackUp,
    ...(ref.t ? { threadId: ref.t } : {}),
  })
  await respond(ephemeral(r.ok ? 'Thanks for the feedback.' : 'That feedback could not be recorded. Try again later.'))
}

async function chooseAgent(deps: BotDeps, caller: Caller, respond: Respond, p: InteractionPayload, a: BlockAction): Promise<void> {
  const agent = authorizeAgent(deps, a.selected_option?.value ?? '')
  const fromHome = p.view?.type === 'home'
  if (!agent.ok) {
    if (!fromHome) await respond(ephemeral(`That agent is not allowed: ${escapeMrkdwn(agent.error)}`))
    return
  }
  await deps.state.setUserAgent(caller.teamId, caller.userId, agent.fqn)
  if (fromHome) await publishHome(deps, caller)
  else await respond(ephemeral(`Your agent is now ${escapeMrkdwn(agent.fqn)}.`))
}

/** The Home tab's DM write-back toggle; the user's own DMs need no admin. */
async function toggleDmWriteback(deps: BotDeps, caller: Caller, on: boolean): Promise<void> {
  if (!deps.config.writeback.allowWriteback) return
  await deps.state.setWriteback(caller.teamId, `user:${caller.userId}`, on ? '*' : undefined)
  await publishHome(deps, caller)
}

function blockAction(deps: BotDeps, caller: Caller, respond: Respond, p: InteractionPayload): Ack {
  const a = p.actions?.[0]
  const id = a?.action_id ?? ''
  if (!a || id === ACTION.signIn || id === ACTION.openFull || id.startsWith(`${ACTION.openUrl}_`)) return {}
  if (id === ACTION.writebackDm) return { work: () => toggleDmWriteback(deps, caller, a.value === 'on') }
  if (id === ACTION.signOut) {
    if (!deps.config.perUser) return {}
    return { unlink: true, work: () => publishHome(deps, caller, { signedOut: true }) }
  }
  if (!credentialOf(caller)) {
    return { work: () => respond(ephemeral('Sign in to Snowflake', signInPrompt(caller))) }
  }
  if (id.startsWith(`${ACTION.suggest}_`)) {
    const question = a.value?.trim()
    const { channel, threadTs } = suggestionTarget(p)
    if (!question || !channel) return {}
    return { work: () => askAndReport(deps, caller, respond, { channel, question, threadTs }) }
  }
  if (id === ACTION.feedbackUp || id === ACTION.feedbackDown) return { work: () => feedback(deps, caller, respond, a) }
  if (id === ACTION.chooseAgent) return { work: () => chooseAgent(deps, caller, respond, p, a) }
  return {}
}

/** Block actions and the message shortcut. Acks are empty; replies go via response_url. */
export function handleInteraction(deps: BotDeps, caller: Caller, p: InteractionPayload): Ack {
  const slack = deps.slack(caller.botToken)
  const respond: Respond = (body) => (p.response_url ? slack.respond(p.response_url, body) : Promise.resolve())
  if (p.type === 'block_actions') return blockAction(deps, caller, respond, p)
  if (p.type === 'message_action' && p.callback_id === ASK_SHORTCUT) {
    const channel = p.channel?.id
    const question = p.message?.text?.trim()
    if (!channel || !question) return {}
    if (!credentialOf(caller)) return { work: () => respond(ephemeral('Sign in to Snowflake', signInPrompt(caller))) }
    const threadTs = p.message?.thread_ts ?? p.message?.ts
    return { work: () => askAndReport(deps, caller, respond, { channel, question, threadTs }) }
  }
  return {}
}
