// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writebackResultBlocks } from '../render/blocks.js'
import { answerEvents, caller, config, cortex, makeDeps, PAT_ENV, sse } from '../test/helpers.js'
import { handleCommand } from './commands.js'
import { handleInteraction } from './interactivity.js'
import { runTurn, type TurnInput } from './turn.js'
import {
  applyWriteback,
  dmWritebackState,
  effectiveKinds,
  normalizeSlackAction,
  parseWritebackSetting,
  visibleText,
  writebackPreamble,
  writebackScope,
} from './writeback.js'

const ON_ENV = { ...PAT_ENV, SLACK_ALLOW_WRITEBACK: 'true', SLACK_WRITEBACK_CHANNELS: 'COTHER' }
const NOW_S = 1_800_000_000
const fence = (o: unknown) => '```slack-action\n' + JSON.stringify(o) + '\n```'

let warn: ReturnType<typeof vi.spyOn>
let info: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  info = vi.spyOn(console, 'info').mockImplementation(() => {})
})
afterEach(() => {
  warn.mockRestore()
  info.mockRestore()
})

function onDeps(env: Record<string, string> = ON_ENV) {
  return makeDeps({ cfg: config(env), now: () => NOW_S * 1000 })
}
const ctx = (over = {}) => ({ caller: caller(), channel: 'C1', threadTs: '1.1', answerKey: '42', ...over })

describe('policy', () => {
  it('scopes DMs to the user and channels to the channel', () => {
    expect(writebackScope(caller(), 'D1')).toBe('user:U1')
    expect(writebackScope(caller(), 'C1')).toBe('channel:C1')
  })

  it('is the ceiling ∩ the conversation setting, default deny', async () => {
    const off = makeDeps()
    await off.state.setWriteback('T1', 'channel:C1', '*')
    expect(await effectiveKinds(off, caller(), 'C1')).toEqual([])
    expect(await dmWritebackState(off, caller())).toBeUndefined()

    const deps = onDeps({ ...ON_ENV, SLACK_WRITEBACK_KINDS: 'postMessage,openUrl' })
    expect(await effectiveKinds(deps, caller(), 'C1')).toEqual([])
    await deps.state.setWriteback('T1', 'channel:C1', '*')
    expect(await effectiveKinds(deps, caller(), 'C1')).toEqual(['postMessage', 'openUrl'])
    await deps.state.setWriteback('T1', 'channel:C1', 'createCanvas,openUrl')
    expect(await effectiveKinds(deps, caller(), 'C1')).toEqual(['openUrl'])
    expect(await dmWritebackState(deps, caller())).toEqual({ on: false, kinds: ['postMessage', 'openUrl'] })
    await deps.state.setWriteback('T1', 'user:U1', '*')
    expect(await dmWritebackState(deps, caller())).toEqual({ on: true, kinds: ['postMessage', 'openUrl'] })
  })

  it('parses the command argument', () => {
    expect(parseWritebackSetting('')).toEqual({ ok: true })
    expect(parseWritebackSetting('off')).toEqual({ ok: true })
    expect(parseWritebackSetting('all')).toEqual({ ok: true, value: '*' })
    expect(parseWritebackSetting('postMessage, openUrl postMessage')).toEqual({ ok: true, value: 'postMessage,openUrl' })
    const bad = parseWritebackSetting('postMessage,deleteAll')
    expect(bad.ok).toBe(false)
    expect(!bad.ok && bad.error).toContain('`deleteAll`')
  })

  it('tells the agent only the allowed kinds', () => {
    expect(writebackPreamble([])).toBeUndefined()
    const p = writebackPreamble(['openUrl'])!
    expect(p).toContain('slack-action')
    expect(p).toContain('openUrl')
    expect(p).not.toContain('postMessage')
  })
})

describe('normalizeSlackAction', () => {
  const n = (raw: Record<string, unknown>) => normalizeSlackAction(raw, String(raw.action), NOW_S)

  it('validates messages and targets', () => {
    expect(n({ action: 'postMessage', text: ' hi ' })).toEqual({ action: 'postMessage', text: 'hi' })
    expect(n({ action: 'postMessage', text: 'hi', channel: '<#C9ABC|general>' })).toEqual({ action: 'postMessage', text: 'hi', channel: 'C9ABC' })
    expect(n({ action: 'postMessage', text: 'hi', channel: '#general' })).toMatch(/channel id/)
    expect(n({ action: 'postMessage' })).toMatch(/text is required/)
    expect(n({ action: 'postMessage', text: 'x'.repeat(3001) })).toMatch(/3000/)
  })

  it('bounds the schedule time', () => {
    expect(n({ action: 'scheduleMessage', text: 'hi', postAt: NOW_S + 3600 })).toMatchObject({ postAt: NOW_S + 3600 })
    expect(n({ action: 'scheduleMessage', text: 'hi', postAt: String(NOW_S + 3600) })).toMatchObject({ postAt: NOW_S + 3600 })
    expect(n({ action: 'scheduleMessage', text: 'hi', post_at: new Date((NOW_S + 7200) * 1000).toISOString() })).toMatchObject({ postAt: NOW_S + 7200 })
    expect(n({ action: 'scheduleMessage', text: 'hi', postAt: NOW_S + 10 })).toMatch(/future/)
    expect(n({ action: 'scheduleMessage', text: 'hi', postAt: NOW_S + 121 * 86400 })).toMatch(/120 days/)
    expect(n({ action: 'scheduleMessage', text: 'hi', postAt: 'soon' })).toMatch(/ISO/)
  })

  it('validates canvases and links', () => {
    expect(n({ action: 'createCanvas', title: 'T', markdown: '# M' })).toEqual({ action: 'createCanvas', title: 'T', markdown: '# M' })
    expect(n({ action: 'createCanvas', title: 'T' })).toMatch(/required/)
    expect(n({ action: 'createCanvas', title: 'x'.repeat(121), markdown: 'm' })).toMatch(/too large/)
    expect(n({ action: 'openUrl', url: 'https://example.com/a' })).toEqual({ action: 'openUrl', url: 'https://example.com/a', label: 'example.com' })
    for (const url of ['http://example.com', 'javascript:alert(1)', 'https://u:p@example.com', 'nope']) {
      expect(n({ action: 'openUrl', url })).toMatch(/https URL/)
    }
    expect(n({ action: 'other' })).toBe('Unsupported action.')
  })
})

describe('applyWriteback', () => {
  it('leaves an answer without fences untouched', async () => {
    const deps = onDeps()
    expect(await applyWriteback(deps, ctx(), 'Plain', ['postMessage'])).toEqual({ text: 'Plain', results: [] })
    expect(deps.fake.calls).toEqual([])
  })

  it('strips fences and reports them as not applied when the conversation has not opted in', async () => {
    const deps = onDeps()
    const r = await applyWriteback(deps, ctx(), `Before\n\n${fence({ action: 'postMessage', text: 'hi' })}\n\nAfter`, [])
    expect(r.text).toBe('Before\n\nAfter')
    expect(r.results).toEqual([{ kind: 'postMessage', ok: false, message: 'Write-back is not turned on for this conversation.' }])
    expect(deps.fake.calls).toEqual([])
  })

  it('denies a kind outside the effective set and bad JSON', async () => {
    const deps = onDeps()
    const r = await applyWriteback(deps, ctx(), [fence({ action: 'createCanvas', title: 'T', markdown: 'm' }), '```slack-action\n{nope\n```'].join('\n'), ['postMessage'])
    expect(r.results.map((x) => [x.kind, x.ok, x.message])).toEqual([
      ['createCanvas', false, 'Action "createCanvas" is not allowed.'],
      ['action', false, 'Invalid slack-action JSON.'],
    ])
    expect(deps.fake.calls).toEqual([])
  })

  it('posts in the thread, escaped and attributed, exactly once per answer', async () => {
    const deps = onDeps()
    const md = fence({ action: 'postMessage', text: 'Ping <!channel> *now*' })
    const r = await applyWriteback(deps, ctx(), md, ['postMessage'])
    expect(r.results).toEqual([{ kind: 'postMessage', ok: true, message: 'Posted the message here.' }])
    const args = deps.fake.last('chat.postMessage')!
    expect(args).toMatchObject({ channel: 'C1', thread_ts: '1.1', unfurl_links: false, unfurl_media: false })
    expect(String(args.text)).not.toContain('<!channel>')
    expect(JSON.stringify(args.blocks)).toContain('Posted by Snowflake Agents for <@U1>')

    const again = await applyWriteback(deps, ctx(), md, ['postMessage'])
    expect(again.results).toEqual([{ kind: 'postMessage', ok: false, message: 'Already applied.' }])
    expect(deps.fake.methods()).toEqual(['chat.postMessage'])
  })

  it('posts to another channel only when it is on the list', async () => {
    const deps = onDeps()
    const r = await applyWriteback(
      deps,
      ctx(),
      [fence({ action: 'postMessage', text: 'a', channel: 'COTHER' }), fence({ action: 'postMessage', text: 'b', channel: 'CSECRET' })].join('\n'),
      ['postMessage'],
    )
    expect(r.results.map((x) => x.message)).toEqual(['Posted the message to <#COTHER>.', '<#CSECRET> is not on the write-back channel list.'])
    expect(deps.fake.last('chat.postMessage')).toMatchObject({ channel: 'COTHER' })
    expect(deps.fake.last('chat.postMessage')!.thread_ts).toBeUndefined()
  })

  it('schedules, creates a private canvas and renders links', async () => {
    const deps = onDeps()
    deps.fake.results['canvases.create'] = { canvas_id: 'F123' }
    const md = [
      fence({ action: 'scheduleMessage', text: 'later', postAt: NOW_S + 3600 }),
      fence({ action: 'createCanvas', title: 'Q3 review', markdown: '# Q3' }),
      fence({ action: 'openUrl', url: 'https://example.com/r', label: 'Report' }),
    ].join('\n')
    const r = await applyWriteback(deps, ctx(), md, ['scheduleMessage', 'createCanvas', 'openUrl'])
    expect(r.results.every((x) => x.ok)).toBe(true)
    expect(r.results[0]!.message).toContain(`<!date^${NOW_S + 3600}^`)
    expect(deps.fake.last('chat.scheduleMessage')).toMatchObject({ channel: 'C1', thread_ts: '1.1', post_at: NOW_S + 3600 })
    expect(deps.fake.last('canvases.create')).toEqual({ title: 'Q3 review', document_content: { type: 'markdown', markdown: '# Q3' } })
    expect(deps.fake.last('canvases.access.set')).toEqual({ canvas_id: 'F123', access_level: 'write', user_ids: ['U1'] })
    expect(r.results[1]).toMatchObject({ url: 'https://app.slack.com/docs/T1/F123', label: 'Open canvas' })
    expect(r.results[2]).toEqual({ kind: 'openUrl', ok: true, message: '', url: 'https://example.com/r', label: 'Report' })

    const blocks = writebackResultBlocks(r.results)
    expect(JSON.stringify(blocks)).toContain('open_url_1')
    expect(JSON.stringify(blocks)).toContain('https://example.com/r')
  })

  it('maps Slack errors to plain copy', async () => {
    const deps = onDeps()
    deps.fake.fail['chat.postMessage'] = 'not_in_channel'
    deps.fake.fail['canvases.create'] = 'weird_error'
    const r = await applyWriteback(
      deps,
      ctx(),
      [fence({ action: 'postMessage', text: 'a' }), fence({ action: 'createCanvas', title: 'T', markdown: 'm' })].join('\n'),
      ['postMessage', 'createCanvas'],
    )
    expect(r.results.map((x) => x.message)).toEqual(['I am not a member of that channel.', 'Slack rejected the action.'])
    const lost = await applyWriteback(onDeps(), ctx(), fence({ action: 'createCanvas', title: 'T', markdown: 'm' }), ['createCanvas'])
    expect(lost.results[0]).toMatchObject({ ok: false, message: 'Slack did not return the canvas.' })
  })
})

describe('visibleText', () => {
  it('holds back fences while streaming, and stays a prefix of the final text', () => {
    expect(visibleText('Hello')).toBe('Hello')
    expect(visibleText('Hello\n``')).toBe('Hello')
    expect(visibleText('Hello\n```slack')).toBe('Hello')
    expect(visibleText('Hello\n```python')).toBe('Hello\n```python')
    expect(visibleText('Hello\n\n```slack-action\n{"action":')).toBe('Hello')
    expect(visibleText('Hello\n\n\n\n```slack-action\n{}\n```\nAfter')).toBe('Hello')
  })
})

describe('commands and Home toggle', () => {
  const cmd = (text: string, over = {}) => ({ command: '/snowflake', text, user_id: 'U1', team_id: 'T1', channel_id: 'C1', response_url: 'https://hooks.slack.com/r', ...over })
  const reply = (deps: ReturnType<typeof makeDeps>) => String(deps.fake.responses.at(-1)?.body.text)

  it('refuses when the ceiling is off', async () => {
    const deps = makeDeps()
    await handleCommand(deps, caller(), cmd('writeback all')).work?.()
    expect(reply(deps)).toBe('Write-back is turned off for this workspace.')
  })

  it('lets admins set a channel and anyone set their DMs', async () => {
    const deps = onDeps({ ...ON_ENV, SLACK_CHANNEL_ADMINS: 'UADMIN' })
    deps.fake.results['users.info'] = { user: {} }
    await handleCommand(deps, caller(), cmd('writeback all')).work?.()
    expect(reply(deps)).toMatch(/Only workspace admins/)
    expect(await deps.state.getWriteback('T1', 'channel:C1')).toBeUndefined()

    await handleCommand(deps, caller({ userId: 'UADMIN' }), cmd('writeback postMessage')).work?.()
    expect(reply(deps)).toBe('Write-back is on in this channel: postMessage.')
    await handleCommand(deps, caller({ userId: 'UADMIN' }), cmd('writeback bogus')).work?.()
    expect(reply(deps)).toMatch(/Unknown action/)
    await handleCommand(deps, caller({ userId: 'UADMIN' }), cmd('writeback off')).work?.()
    expect(reply(deps)).toBe('Write-back is off in this channel.')

    await handleCommand(deps, caller(), cmd('writeback all', { channel_id: 'D1' })).work?.()
    expect(reply(deps)).toBe('Write-back is on in your DMs: postMessage, scheduleMessage, createCanvas, openUrl.')
  })

  it('toggles DM write-back from the Home tab', async () => {
    const action = (value: string) => ({ type: 'block_actions', team: { id: 'T1' }, user: { id: 'U1' }, actions: [{ action_id: 'writeback_dm', value }] })
    const deps = onDeps()
    await handleInteraction(deps, caller(), action('on') as never).work?.()
    expect(await deps.state.getWriteback('T1', 'user:U1')).toBe('*')
    expect(JSON.stringify(deps.fake.last('views.publish'))).toContain('writeback_dm')
    await handleInteraction(deps, caller(), action('off') as never).work?.()
    expect(await deps.state.getWriteback('T1', 'user:U1')).toBeUndefined()

    const off = makeDeps()
    await handleInteraction(off, caller(), action('on') as never).work?.()
    expect(await off.state.getWriteback('T1', 'user:U1')).toBeUndefined()
    expect(handleInteraction(off, caller(), { ...action('on'), actions: [{ action_id: 'open_url_0' }] } as never)).toEqual({})
  })
})

describe('runTurn write-back', () => {
  const input = (over: Partial<TurnInput> = {}): TurnInput => ({
    caller: caller(),
    cred: { token: 'tok', tokenType: 'OAUTH' },
    channel: 'C1',
    threadTs: '1.1',
    chainKey: '1.1',
    question: 'Sales?',
    personal: false,
    ...over,
  })

  it('adds the preamble, hides the fence from the stream and applies it once', async () => {
    const answer = `Sent it.\n\n${fence({ action: 'postMessage', text: 'Sales are up' })}`
    const c = cortex([sse(answerEvents(answer))])
    const deps = makeDeps({ cfg: config(ON_ENV), fetch: c.fetchImpl, now: () => NOW_S * 1000 })
    await deps.state.setWriteback('T1', 'channel:C1', 'postMessage')
    await runTurn(deps, input())
    expect(JSON.stringify(c.runs()[0]!.body)).toContain('[Slack actions]')
    expect(deps.fake.last('chat.appendStream')!.markdown_text).toBe('Sent it.')
    expect(JSON.stringify(deps.fake.calls)).not.toContain('slack-action')
    expect(deps.fake.last('chat.postMessage')).toMatchObject({ channel: 'C1', thread_ts: '1.1' })
    expect(JSON.stringify(deps.fake.last('chat.stopStream'))).toContain('writeback_results')
  })

  it('sends no preamble and runs nothing without an opt-in', async () => {
    const c = cortex([sse(answerEvents(fence({ action: 'postMessage', text: 'x' })))])
    const deps = makeDeps({ cfg: config(ON_ENV), fetch: c.fetchImpl, now: () => 0 })
    await runTurn(deps, input())
    expect(JSON.stringify(c.runs()[0]!.body)).not.toContain('[Slack actions]')
    expect(deps.fake.methods()).not.toContain('chat.postMessage')
    expect(JSON.stringify(deps.fake.calls)).toContain('Write-back is not turned on for this conversation.')
  })
})
