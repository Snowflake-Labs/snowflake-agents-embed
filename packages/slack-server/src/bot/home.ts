// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { homeView, signInBlocks, type Block } from '../render/blocks.js'
import { availableAgents, pickAgent } from './agents.js'
import { credentialOf, text, type BotDeps, type Caller } from './deps.js'
import { dmWritebackState } from './writeback.js'

export const NO_LINK_COPY = 'Sign-in is not available right now. Try again in a minute.'
export const TRANSIENT_COPY = 'Snowflake did not renew your sign-in just now. Try again in a moment; you do not need to sign in again.'

/** The sign-in prompt for a caller with no usable link (the URL is single use and private to them). */
export function signInPrompt(caller: Caller): Block[] {
  if (caller.identity.kind !== 'sign-in') return [text(NO_LINK_COPY)]
  if (caller.identity.transient) return [text(TRANSIENT_COPY)]
  return caller.identity.signInUrl ? signInBlocks(caller.identity.signInUrl) : [text(NO_LINK_COPY)]
}

/** Sends the sign-in prompt only to the caller: as a DM message in an IM, else an ephemeral. */
export async function sendSignIn(deps: BotDeps, caller: Caller, channel: string, threadTs?: string): Promise<void> {
  const slack = deps.slack(caller.botToken)
  const blocks = signInPrompt(caller)
  const args = { channel, text: 'Sign in to Snowflake', blocks, ...(threadTs ? { thread_ts: threadTs } : {}) }
  if (channel.startsWith('D')) await slack.call('chat.postMessage', args)
  else await slack.call('chat.postEphemeral', { ...args, user: caller.userId })
}

export async function publishHome(deps: BotDeps, caller: Caller, opts: { signedOut?: boolean } = {}): Promise<void> {
  const cred = opts.signedOut ? undefined : credentialOf(caller)
  const signedIn = Boolean(cred)
  const agents = cred ? await availableAgents(deps, cred) : []
  const current = await pickAgent(deps, { teamId: caller.teamId, channelId: '', userId: caller.userId, personal: true })
  const view = homeView({
    agents,
    current,
    perUser: deps.config.perUser,
    signedIn,
    signInUrl: !opts.signedOut && caller.identity.kind === 'sign-in' ? caller.identity.signInUrl : undefined,
    edgePublicUrl: deps.config.edgePublicUrl,
    dmWriteback: await dmWritebackState(deps, caller),
  })
  await deps.slack(caller.botToken).call('views.publish', { user_id: caller.userId, view })
}
