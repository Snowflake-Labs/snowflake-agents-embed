// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { getSampleQuestions } from '@snowflake-agents-embed/cortex-server/snowflake/agent-details'
import { agentPickerBlocks, escapeMrkdwn, HELP_TEXT, suggestionBlock, type Block } from '../render/blocks.js'
import { authorizeAgent, availableAgents, isChannelAdmin, pickAgent } from './agents.js'
import { credentialOf, errMsg, errorRef, text, type Ack, type BotDeps, type Caller } from './deps.js'
import { signInPrompt } from './home.js'
import { ask, isNotInChannel, NOT_IN_CHANNEL_COPY } from './turn.js'
import { effectiveKinds, parseWritebackSetting, writebackScope } from './writeback.js'

const MAX_STARTERS = 5

/** The slash command form fields this handler reads. */
export interface SlashCommand {
  command?: string
  text?: string
  user_id?: string
  team_id?: string
  /** Slack Connect: the invoking user's own team. */
  user_team?: string
  channel_id?: string
  response_url?: string
}

function ephemeral(t: string, blocks?: Block[]): Record<string, unknown> {
  return { response_type: 'ephemeral', text: t, ...(blocks ? { blocks } : {}) }
}

/** `/snowflake <subcommand | question>`. Quick replies go on the ack; slow ones via response_url. */
export function handleCommand(deps: BotDeps, caller: Caller, cmd: SlashCommand): Ack {
  const raw = (cmd.text ?? '').trim()
  const [head = '', ...rest] = raw.split(/\s+/)
  const sub = head.toLowerCase()
  const arg = rest.join(' ').trim()
  const channel = cmd.channel_id ?? ''
  const slack = deps.slack(caller.botToken)
  const respond = (body: Record<string, unknown>) =>
    cmd.response_url ? slack.respond(cmd.response_url, body) : Promise.resolve()

  if (!raw || sub === 'help') return { body: ephemeral(HELP_TEXT) }

  if (sub === 'signout' || sub === 'sign-out' || sub === 'logout') {
    if (!deps.config.perUser) return { body: ephemeral('Sign-out applies only when each person signs in to Snowflake.') }
    return { body: ephemeral('You are signed out of Snowflake.'), unlink: true }
  }

  const cred = credentialOf(caller)
  if (!cred) return { body: ephemeral('Sign in to Snowflake', signInPrompt(caller)) }

  switch (sub) {
    case 'agents':
      return {
        work: async () => {
          const agents = await availableAgents(deps, cred)
          const current = await pickAgent(deps, { teamId: caller.teamId, channelId: channel, userId: caller.userId, personal: true })
          await respond(ephemeral('Choose an agent', agentPickerBlocks(agents, current)))
        },
      }
    case 'starters':
      return {
        work: async () => {
          const fqn = await pickAgent(deps, { teamId: caller.teamId, channelId: channel, userId: caller.userId, personal: channel.startsWith('D') })
          const agent = authorizeAgent(deps, fqn)
          let questions: string[] = []
          if (agent.ok) {
            try {
              questions = await getSampleQuestions(deps.config.snowflakeAccount, cred, agent.fqn)
            } catch (e) {
              console.warn(`[slack] sample questions failed: ${errMsg(e)}`)
            }
          }
          const block = suggestionBlock(questions, MAX_STARTERS)
          await respond(block ? ephemeral('Try one of these', [text('Try one of these:'), block]) : ephemeral('This agent has no sample questions.'))
        },
      }
    case 'channel-agent':
      return {
        work: async () => {
          if (!channel || channel.startsWith('D')) return respond(ephemeral('Run `/snowflake channel-agent` in a channel.'))
          if (!(await isChannelAdmin(deps, slack, caller.userId))) {
            return respond(ephemeral('Only workspace admins can set a channel’s default agent.'))
          }
          if (!arg || arg.toLowerCase() === 'reset') {
            await deps.state.setChannelAgent(caller.teamId, channel, undefined)
            return respond(ephemeral(`This channel now uses the default agent, ${escapeMrkdwn(deps.config.defaultAgentFqn)}.`))
          }
          const agent = authorizeAgent(deps, arg)
          if (!agent.ok) return respond(ephemeral(`That agent is not allowed: ${escapeMrkdwn(agent.error)}`))
          await deps.state.setChannelAgent(caller.teamId, channel, agent.fqn)
          await respond(ephemeral(`This channel’s default agent is now ${escapeMrkdwn(agent.fqn)}.`))
        },
      }
    case 'writeback':
      return { work: () => setWriteback(deps, caller, respond, channel, arg) }
    default:
      return {
        work: async () => {
          try {
            await ask(deps, caller, cred, { channel, question: raw })
          } catch (e) {
            if (isNotInChannel(e)) return respond(ephemeral(NOT_IN_CHANNEL_COPY))
            const ref = errorRef()
            console.error(`[slack] command failed (ref ${ref}): ${errMsg(e)}`)
            await respond(ephemeral(`Something went wrong (ref ${ref}). Try again.`))
          }
        },
      }
  }
}

/** `/snowflake writeback <actions|all|off>`: admins set a channel; anyone sets their own DMs. */
async function setWriteback(
  deps: BotDeps,
  caller: Caller,
  respond: (body: Record<string, unknown>) => Promise<unknown>,
  channel: string,
  arg: string,
): Promise<void> {
  if (!deps.config.writeback.allowWriteback) return void (await respond(ephemeral('Write-back is turned off for this workspace.')))
  if (!channel) return void (await respond(ephemeral('Run `/snowflake writeback` in a conversation.')))
  const dm = channel.startsWith('D')
  const slack = deps.slack(caller.botToken)
  if (!dm && !(await isChannelAdmin(deps, slack, caller.userId))) {
    return void (await respond(ephemeral('Only workspace admins can turn on write-back in a channel.')))
  }
  const setting = parseWritebackSetting(arg)
  if (!setting.ok) return void (await respond(ephemeral(setting.error)))
  await deps.state.setWriteback(caller.teamId, writebackScope(caller, channel), setting.value)
  const kinds = await effectiveKinds(deps, caller, channel)
  const where = dm ? 'your DMs' : 'this channel'
  await respond(ephemeral(kinds.length ? `Write-back is on in ${where}: ${kinds.join(', ')}.` : `Write-back is off in ${where}.`))
}
