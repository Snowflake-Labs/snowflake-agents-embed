// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { signSnapshotParam } from '../share.js'
import { AGENT, answerEvents, caller, config, cortex, EDGE, makeDeps, PAT_ENV, signedOut, sse } from '../test/helpers.js'
import { availableAgents, isChannelAdmin, pickAgent } from './agents.js'
import { handleCommand } from './commands.js'
import { eventUser, handleEvent, type EventCallback } from './events.js'
import { NO_LINK_COPY, publishHome, sendSignIn, signInPrompt, TRANSIENT_COPY } from './home.js'
import { ASK_SHORTCUT, handleInteraction, type InteractionPayload } from './interactivity.js'

const mocks = vi.hoisted(() => ({
  samples: vi.fn(async (): Promise<string[]> => []),
  list: vi.fn(async () => [{ fqn: 'D.S.LISTED' }]),
  feedback: vi.fn(async () => ({ ok: true })),
}))
vi.mock('@snowflake-agents-embed/cortex-server/snowflake/agent-details', () => ({ getSampleQuestions: mocks.samples }))
vi.mock('@snowflake-agents-embed/cortex-server/snowflake/list-agents', () => ({ listAgentsForUser: mocks.list }))
vi.mock('@snowflake-agents-embed/cortex-server/snowflake/feedback', () => ({ submitFeedback: mocks.feedback }))

const STATIC_ENV = { ...PAT_ENV, AGENT_ALLOW_LIST: JSON.stringify([{ fqn: AGENT, displayName: 'Superstore' }]) }
const SHARE_SECRET = 's'.repeat(32)
const cred = { token: 'tok', tokenType: 'OAUTH' as const }

let warn: ReturnType<typeof vi.spyOn>
let error: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  error = vi.spyOn(console, 'error').mockImplementation(() => {})
  mocks.samples.mockReset().mockResolvedValue([])
  mocks.list.mockClear()
  mocks.feedback.mockReset().mockResolvedValue({ ok: true })
})
afterEach(() => {
  warn.mockRestore()
  error.mockRestore()
})

async function run(ack: { work?: () => Promise<void> }) {
  await ack.work?.()
}

describe('agents', () => {
  it('picks the personal or channel choice, then the default', async () => {
    const deps = makeDeps()
    const w = { teamId: 'T1', channelId: 'C1', userId: 'U1', personal: true }
    expect(await pickAgent(deps, w)).toBe(AGENT)
    await deps.state.setUserAgent('T1', 'U1', 'A.B.U')
    await deps.state.setChannelAgent('T1', 'C1', 'A.B.C')
    expect(await pickAgent(deps, w)).toBe('A.B.U')
    expect(await pickAgent(deps, { ...w, personal: false })).toBe('A.B.C')
  })

  it('lists the allow-list in static mode, SHOW AGENTS otherwise', async () => {
    expect(await availableAgents(makeDeps({ cfg: config(STATIC_ENV) }), cred)).toEqual([{ fqn: AGENT, displayName: 'Superstore' }])
    expect(await availableAgents(makeDeps(), cred)).toEqual([{ fqn: 'D.S.LISTED' }])
    mocks.list.mockRejectedValueOnce(new Error('denied'))
    expect(await availableAgents(makeDeps(), cred)).toEqual([])
  })

  it('channel admins: allow-list, admin/owner flags, lookup failure', async () => {
    const deps = makeDeps({ cfg: config({ ...PAT_ENV, SLACK_CHANNEL_ADMINS: 'U9' }) })
    expect(await isChannelAdmin(deps, deps.fake, 'U9')).toBe(true)
    deps.fake.results['users.info'] = { user: { is_owner: true } }
    expect(await isChannelAdmin(deps, deps.fake, 'U1')).toBe(true)
    deps.fake.results['users.info'] = { user: {} }
    expect(await isChannelAdmin(deps, deps.fake, 'U1')).toBe(false)
    deps.fake.fail['users.info'] = 'user_not_found'
    expect(await isChannelAdmin(deps, deps.fake, 'U1')).toBe(false)
  })
})

describe('home', () => {
  it('signInPrompt uses the link, else the no-link copy', () => {
    expect(JSON.stringify(signInPrompt(caller({ identity: signedOut('https://e.example.com/l') })))).toContain('https://e.example.com/l')
    expect(JSON.stringify(signInPrompt(caller({ identity: signedOut() })))).toContain(NO_LINK_COPY)
    const transient = JSON.stringify(signInPrompt(caller({ identity: { kind: 'sign-in', transient: true } })))
    expect(transient).toContain(TRANSIENT_COPY)
    expect(transient).not.toContain('link/start')
  })

  it('sendSignIn: a DM message in an IM, else an ephemeral', async () => {
    const deps = makeDeps()
    await sendSignIn(deps, caller({ identity: signedOut() }), 'D1')
    await sendSignIn(deps, caller({ identity: signedOut() }), 'C1', '1.1')
    expect(deps.fake.methods()).toEqual(['chat.postMessage', 'chat.postEphemeral'])
    expect(deps.fake.last('chat.postEphemeral')).toMatchObject({ user: 'U1', thread_ts: '1.1' })
  })

  it('publishHome signed in, signed out and forced sign-out', async () => {
    await publishHome(makeDeps({ cfg: config(STATIC_ENV) }), caller())
    const deps = makeDeps({ cfg: config({ ...STATIC_ENV, SLACK_AUTH_MODE: 'snowflake-oauth', EDGE_PUBLIC_URL: EDGE }) })
    await publishHome(deps, caller())
    expect(JSON.stringify(deps.fake.last('views.publish'))).toContain('Superstore')
    await publishHome(deps, caller({ identity: signedOut('https://e.example.com/l') }))
    expect(JSON.stringify(deps.fake.last('views.publish'))).toContain('https://e.example.com/l')
    await publishHome(deps, caller({ identity: signedOut('https://e.example.com/l') }), { signedOut: true })
    expect(JSON.stringify(deps.fake.last('views.publish'))).not.toContain('https://e.example.com/l')
  })
})

describe('handleEvent', () => {
  const ev = (event: EventCallback['event']): EventCallback => ({ type: 'event_callback', team_id: 'T1', event_id: 'Ev1', event })

  it('eventUser reads the event or the assistant thread', () => {
    expect(eventUser(ev({ user: 'U1' }))).toBe('U1')
    expect(eventUser(ev({ assistant_thread: { user_id: 'U2' } }))).toBe('U2')
    expect(eventUser({})).toBeUndefined()
  })

  it('ignores unknown, typeless and bot events', () => {
    const deps = makeDeps()
    expect(handleEvent(deps, caller(), {})).toEqual({})
    expect(handleEvent(deps, caller(), ev({ type: 'reaction_added' }))).toEqual({})
    expect(handleEvent(deps, caller(), ev({ type: 'app_mention', bot_id: 'B', channel: 'C1', user: 'U1' }))).toEqual({})
    expect(handleEvent(deps, caller(), ev({ type: 'message', channel_type: 'channel', channel: 'C1', user: 'U1' }))).toEqual({})
    expect(handleEvent(deps, caller(), ev({ type: 'message', channel_type: 'im', channel: 'D1', user: 'U1', subtype: 'message_changed' }))).toEqual({})
    expect(handleEvent(deps, caller(), ev({ type: 'message', channel_type: 'im', channel: 'D1', user: 'UBOT' }))).toEqual({})
    expect(handleEvent(deps, caller(), ev({ type: 'app_home_opened', tab: 'messages' }))).toEqual({})
    expect(handleEvent(deps, caller(), ev({ type: 'assistant_thread_started', assistant_thread: {} }))).toEqual({})
    expect(handleEvent(deps, caller(), ev({ type: 'tokens_revoked', tokens: {} }))).toEqual({})
  })

  it('answers a mention in its thread with the mention stripped', async () => {
    const c = cortex([sse(answerEvents())])
    const deps = makeDeps({ fetch: c.fetchImpl })
    await run(handleEvent(deps, caller(), ev({ type: 'app_mention', channel: 'C1', user: 'U1', ts: '1.1', text: '<@UBOT> top  sales?' })))
    expect(c.runs()[0]!.body.messages).toEqual([{ role: 'user', content: [{ type: 'text', text: 'top sales?' }] }])
    expect(deps.fake.last('chat.startStream')!.thread_ts).toBe('1.1')
  })

  it('strips a leading mention when the bot id is unknown, and nudges an empty question', async () => {
    const deps = makeDeps()
    await run(handleEvent(deps, caller({ botUserId: undefined }), ev({ type: 'app_mention', channel: 'C1', user: 'U1', ts: '1.1', thread_ts: '0.9', text: '<@UX>' })))
    expect(deps.fake.last('chat.postMessage')).toMatchObject({ thread_ts: '0.9', text: 'Ask me a question about your data.' })
    await run(handleEvent(deps, caller(), ev({ type: 'message', channel_type: 'im', channel: 'D1', user: 'U1', text: ' ' })))
    expect(deps.fake.last('chat.postMessage')!.thread_ts).toBeUndefined()
  })

  it('sends sign-in for a mention without a credential', async () => {
    const deps = makeDeps()
    await run(handleEvent(deps, caller({ identity: signedOut() }), ev({ type: 'app_mention', channel: 'C1', user: 'U1', ts: '1.1', text: 'hi' })))
    expect(deps.fake.methods()).toEqual(['chat.postEphemeral'])
  })

  it('answers a DM on the DM chain, and a pane message with assistant status', async () => {
    const deps = makeDeps({ fetch: cortex([sse(answerEvents()), sse(answerEvents())]).fetchImpl })
    await run(handleEvent(deps, caller(), ev({ type: 'message', channel_type: 'im', channel: 'D1', user: 'U1', ts: '2.2', text: 'q' })))
    expect(await deps.state.getThread('T1', 'D1', 'dm')).toBeDefined()
    await run(handleEvent(deps, caller(), ev({ type: 'message', channel_type: 'im', channel: 'D1', user: 'U1', ts: '3.3', thread_ts: '3.0', text: 'q' })))
    expect(deps.fake.methods()).toContain('assistant.threads.setStatus')
  })

  it('suggests prompts when an assistant thread starts', async () => {
    const started = ev({ type: 'assistant_thread_started', assistant_thread: { user_id: 'U1', channel_id: 'D1', thread_ts: '4.4' } })
    const deps = makeDeps()
    mocks.samples.mockResolvedValueOnce(['a'.repeat(100), 'b', 'c', 'd', 'e'])
    await run(handleEvent(deps, caller(), started))
    const prompts = deps.fake.last('assistant.threads.setSuggestedPrompts')!.prompts as { title: string }[]
    expect(prompts).toHaveLength(4)
    expect(prompts[0]!.title).toHaveLength(75)

    const none = makeDeps()
    await run(handleEvent(none, caller(), started))
    mocks.samples.mockRejectedValueOnce(new Error('x'))
    await run(handleEvent(none, caller(), started))
    expect(none.fake.calls).toEqual([])

    await none.state.setUserAgent('T1', 'U1', 'bad fqn')
    await run(handleEvent(none, caller(), started))
    expect(none.fake.calls).toEqual([])
    await run(handleEvent(none, caller({ identity: signedOut() }), started))
    expect(none.fake.methods()).toEqual(['chat.postMessage'])
  })

  it('publishes home on app_home_opened', async () => {
    const deps = makeDeps()
    await run(handleEvent(deps, caller(), ev({ type: 'app_home_opened', tab: 'home' })))
    expect(deps.fake.methods()).toEqual(['views.publish'])
  })

  it('unfurls signed edge share links only', async () => {
    const deps = makeDeps({ cfg: config({ ...PAT_ENV, EDGE_PUBLIC_URL: EDGE, SHARE_SIGNING_SECRET: SHARE_SECRET }) })
    const s = Buffer.from(JSON.stringify({ t: 'T', q: 'Q', a: 'x'.repeat(700) })).toString('base64url')
    const good = `${EDGE}/share?s=${s}&sig=${signSnapshotParam(s, SHARE_SECRET)}`
    await run(handleEvent(deps, caller(), ev({ type: 'link_shared', channel: 'C1', message_ts: '1.1', links: [{ url: good }, { url: 'https://x.example.com' }, {}] })))
    const args = deps.fake.last('chat.unfurl')!
    expect(args).toMatchObject({ channel: 'C1', ts: '1.1' })
    expect(Object.keys(args.unfurls as object)).toEqual([good])
    expect(JSON.stringify(args.unfurls)).toContain('…')

    await run(handleEvent(deps, caller(), ev({ type: 'link_shared', unfurl_id: 'u', source: 'composer', links: [{ url: good }] })))
    expect(deps.fake.last('chat.unfurl')).toMatchObject({ unfurl_id: 'u', source: 'composer' })
    deps.fake.calls = []
    await run(handleEvent(deps, caller(), ev({ type: 'link_shared', links: [{ url: 'https://x.example.com' }] })))
    expect(deps.fake.calls).toEqual([])
  })

  it('revokes the installation on token revocation and uninstall', async () => {
    const deps = makeDeps()
    await run(handleEvent(deps, caller(), ev({ type: 'tokens_revoked', tokens: { bot: ['UBOT'] } })))
    expect(await deps.installations.get('T1')).toBeUndefined()
    const other = makeDeps()
    await run(handleEvent(other, caller(), ev({ type: 'app_uninstalled' })))
    expect(await other.installations.get('T1')).toBeUndefined()
  })
})

describe('handleCommand', () => {
  const cmd = (text: string, over = {}) => ({ command: '/snowflake', text, user_id: 'U1', team_id: 'T1', channel_id: 'C1', response_url: 'https://hooks.slack.com/r', ...over })

  it('help, sign-out and sign-in gates answer on the ack', () => {
    const deps = makeDeps()
    expect(handleCommand(deps, caller(), cmd('')).body!.text).toContain('/snowflake')
    expect(handleCommand(deps, caller(), cmd('help')).body!.response_type).toBe('ephemeral')
    expect(handleCommand(deps, caller(), cmd('signout')).unlink).toBeUndefined()
    const oauth = makeDeps({ cfg: config({ ...PAT_ENV, SLACK_AUTH_MODE: 'snowflake-oauth', EDGE_PUBLIC_URL: EDGE }) })
    expect(handleCommand(oauth, caller(), cmd('logout')).unlink).toBe(true)
    expect(handleCommand(deps, caller({ identity: signedOut() }), cmd('agents')).body!.blocks).toBeDefined()
  })

  it('agents responds with the picker', async () => {
    const deps = makeDeps({ cfg: config(STATIC_ENV) })
    await run(handleCommand(deps, caller(), cmd('agents')))
    expect(deps.fake.responses[0]!.url).toBe('https://hooks.slack.com/r')
    expect(JSON.stringify(deps.fake.responses[0]!.body)).toContain(AGENT)
    await run(handleCommand(deps, caller(), cmd('agents', { response_url: undefined })))
    expect(deps.fake.responses).toHaveLength(1)
  })

  it('starters lists sample questions, or says there are none', async () => {
    const deps = makeDeps()
    mocks.samples.mockResolvedValueOnce(['one', 'two'])
    await run(handleCommand(deps, caller(), cmd('starters', { channel_id: 'D1' })))
    expect(JSON.stringify(deps.fake.responses[0]!.body)).toContain('suggest_1')
    mocks.samples.mockRejectedValueOnce(new Error('x'))
    await run(handleCommand(deps, caller(), cmd('starters')))
    expect(deps.fake.responses[1]!.body.text).toBe('This agent has no sample questions.')
    await deps.state.setChannelAgent('T1', 'C1', 'bad fqn')
    await run(handleCommand(deps, caller(), cmd('starters')))
    expect(mocks.samples).toHaveBeenCalledTimes(2)
  })

  it('channel-agent: channel only, admins only, set, reset, reject', async () => {
    const deps = makeDeps({ cfg: config({ ...STATIC_ENV, SLACK_CHANNEL_ADMINS: 'U1' }) })
    const reply = () => String(deps.fake.responses.at(-1)!.body.text)
    await run(handleCommand(deps, caller(), cmd('channel-agent x', { channel_id: 'D1' })))
    expect(reply()).toContain('in a channel')
    await run(handleCommand(deps, caller({ userId: 'U2' }), cmd('channel-agent x')))
    expect(reply()).toContain('Only workspace admins')
    await run(handleCommand(deps, caller(), cmd(`channel-agent ${AGENT.toLowerCase()}`)))
    expect(reply()).toContain('default agent is now')
    expect((await deps.state.getChannelAgent('T1', 'C1'))?.toUpperCase()).toBe(AGENT)
    await run(handleCommand(deps, caller(), cmd('channel-agent O.T.HER')))
    expect(reply()).toContain('not allowed')
    await run(handleCommand(deps, caller(), cmd('channel-agent reset')))
    expect(reply()).toContain('now uses the default agent')
    expect(await deps.state.getChannelAgent('T1', 'C1')).toBeUndefined()
  })

  it('asks anything else, reporting not-in-channel and failures', async () => {
    const deps = makeDeps({ fetch: cortex([sse(answerEvents())]).fetchImpl })
    await run(handleCommand(deps, caller(), cmd('top sales')))
    expect(deps.fake.calls[0]!.args.text).toBe('<@U1> asked: top sales')

    const out = makeDeps()
    out.fake.fail['chat.postMessage'] = 'not_in_channel'
    await run(handleCommand(out, caller(), cmd('q')))
    expect(String(out.fake.responses[0]!.body.text)).toContain('/invite')
    out.fake.fail['chat.postMessage'] = 'ratelimited'
    await run(handleCommand(out, caller(), cmd('q')))
    expect(String(out.fake.responses[1]!.body.text)).toContain('Something went wrong')
  })
})

describe('handleInteraction', () => {
  const action = (a: Record<string, unknown>, over: Partial<InteractionPayload> = {}): InteractionPayload => ({
    type: 'block_actions',
    team: { id: 'T1' },
    user: { id: 'U1' },
    response_url: 'https://hooks.slack.com/r',
    container: { type: 'message', channel_id: 'C1', message_ts: '1.1' },
    message: { ts: '1.1' },
    actions: [a as never],
    ...over,
  })

  it('ignores link buttons, unknown actions and payloads', () => {
    const deps = makeDeps()
    expect(handleInteraction(deps, caller(), action({ action_id: 'sign_in' }))).toEqual({})
    expect(handleInteraction(deps, caller(), action({ action_id: 'open_full' }))).toEqual({})
    expect(handleInteraction(deps, caller(), action({ action_id: 'nope' }))).toEqual({})
    expect(handleInteraction(deps, caller(), { type: 'block_actions' })).toEqual({})
    expect(handleInteraction(deps, caller(), { type: 'view_submission' })).toEqual({})
    expect(handleInteraction(deps, caller(), { type: 'message_action', callback_id: ASK_SHORTCUT })).toEqual({})
  })

  it('sign-out unlinks only in per-user modes', async () => {
    expect(handleInteraction(makeDeps(), caller(), action({ action_id: 'sign_out' }))).toEqual({})
    const oauth = makeDeps({ cfg: config({ ...PAT_ENV, SLACK_AUTH_MODE: 'snowflake-oauth', EDGE_PUBLIC_URL: EDGE }) })
    const ack = handleInteraction(oauth, caller(), action({ action_id: 'sign_out' }))
    expect(ack.unlink).toBe(true)
    await run(ack)
    expect(oauth.fake.methods()).toEqual(['views.publish'])
  })

  it('prompts sign-in without a credential', async () => {
    const deps = makeDeps()
    await run(handleInteraction(deps, caller({ identity: signedOut() }), action({ action_id: 'suggest_0', value: 'q' })))
    expect(deps.fake.responses[0]!.body.text).toBe('Sign in to Snowflake')
    await run(handleInteraction(deps, caller({ identity: signedOut() }), action({ action_id: 'suggest_0' }, { response_url: undefined })))
    expect(deps.fake.responses).toHaveLength(1)
  })

  it('answers a suggestion in the source thread', async () => {
    const deps = makeDeps({ fetch: cortex([sse(answerEvents())]).fetchImpl })
    await run(handleInteraction(deps, caller(), action({ action_id: 'suggest_0', value: 'q' }, { message: { ts: '1.1', thread_ts: '0.5' } })))
    expect(deps.fake.last('chat.startStream')!.thread_ts).toBe('0.5')
    expect(handleInteraction(deps, caller(), action({ action_id: 'suggest_0', value: ' ' }))).toEqual({})
    expect(handleInteraction(deps, caller(), action({ action_id: 'suggest_0', value: 'q' }, { container: {}, channel: undefined }))).toEqual({})
  })

  it('answers an ephemeral or DM suggestion without a source thread', async () => {
    const deps = makeDeps({ fetch: cortex([sse(answerEvents()), sse(answerEvents())]).fetchImpl })
    await run(handleInteraction(deps, caller(), action({ action_id: 'suggest_0', value: 'q' }, { container: { channel_id: 'C1', is_ephemeral: true } })))
    expect(deps.fake.calls[0]!.args.text).toBe('<@U1> asked: q')
    deps.fake.calls = []
    await run(handleInteraction(deps, caller(), action({ action_id: 'suggest_0', value: 'q' }, { container: { channel_id: 'D1' } })))
    expect(deps.fake.methods()[0]).toBe('chat.postMessage')
    expect(deps.fake.calls[0]!.args.thread_ts).toBeUndefined()
  })

  it('reports ask failures', async () => {
    const deps = makeDeps()
    deps.fake.fail['chat.postMessage'] = 'channel_not_found'
    const p = action({ action_id: 'suggest_0', value: 'q' }, { container: { channel_id: 'C1', type: 'view' } })
    await run(handleInteraction(deps, caller(), p))
    expect(String(deps.fake.responses[0]!.body.text)).toContain('/invite')
    deps.fake.fail['chat.postMessage'] = 'fatal_error'
    await run(handleInteraction(deps, caller(), p))
    expect(String(deps.fake.responses[1]!.body.text)).toContain('Something went wrong')
  })

  it('records feedback', async () => {
    const deps = makeDeps()
    await run(handleInteraction(deps, caller(), action({ action_id: 'feedback_up', value: JSON.stringify({ t: 9, f: AGENT }) })))
    expect(mocks.feedback).toHaveBeenCalledWith('myorg-myacct', expect.anything(), AGENT, { positive: true, threadId: 9 })
    mocks.feedback.mockResolvedValueOnce({ ok: false })
    await run(handleInteraction(deps, caller(), action({ action_id: 'feedback_down', value: JSON.stringify({ f: AGENT, t: 1.5 }) })))
    expect(mocks.feedback).toHaveBeenLastCalledWith('myorg-myacct', expect.anything(), AGENT, { positive: false })
    expect(String(deps.fake.responses[1]!.body.text)).toContain('Try again later')
    await run(handleInteraction(deps, caller(), action({ action_id: 'feedback_up', value: '{' })))
    await run(handleInteraction(deps, caller(), action({ action_id: 'feedback_up', value: JSON.stringify({ f: 1 }) })))
    await run(handleInteraction(deps, caller(), action({ action_id: 'feedback_up', value: JSON.stringify({ f: 'bad fqn' }) })))
    expect(mocks.feedback).toHaveBeenCalledTimes(2)
    expect(deps.fake.responses.slice(2).every((r) => r.body.text === 'That feedback could not be recorded.')).toBe(true)
  })

  it('chooses an agent from a message or the home tab', async () => {
    const deps = makeDeps({ cfg: config(STATIC_ENV) })
    await run(handleInteraction(deps, caller(), action({ action_id: 'choose_agent', selected_option: { value: AGENT } })))
    expect(await deps.state.getUserAgent('T1', 'U1')).toBe(AGENT)
    expect(String(deps.fake.responses[0]!.body.text)).toContain('Your agent is now')
    await run(handleInteraction(deps, caller(), action({ action_id: 'choose_agent', selected_option: { value: 'O.T.HER' } })))
    expect(String(deps.fake.responses[1]!.body.text)).toContain('not allowed')

    const home = { view: { id: 'V', type: 'home' } }
    await run(handleInteraction(deps, caller(), action({ action_id: 'choose_agent', selected_option: { value: AGENT } }, home)))
    await run(handleInteraction(deps, caller(), action({ action_id: 'choose_agent' }, home)))
    expect(deps.fake.methods()).toEqual(['views.publish'])
    expect(deps.fake.responses).toHaveLength(2)
  })

  it('the message shortcut asks about the message in its thread', async () => {
    const deps = makeDeps({ fetch: cortex([sse(answerEvents())]).fetchImpl })
    const p: InteractionPayload = { type: 'message_action', callback_id: ASK_SHORTCUT, channel: { id: 'C1' }, message: { ts: '1.1', text: ' why? ' }, response_url: 'https://hooks.slack.com/r' }
    await run(handleInteraction(deps, caller(), p))
    expect(deps.fake.last('chat.startStream')!.thread_ts).toBe('1.1')
    await run(handleInteraction(deps, caller({ identity: signedOut() }), p))
    expect(deps.fake.responses[0]!.body.text).toBe('Sign in to Snowflake')
  })
})
