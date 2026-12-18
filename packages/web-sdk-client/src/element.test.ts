// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { SnowflakeAgentChatElement, defineSnowflakeAgentChat } from './element.js'
import { EDGE, fakeFrame } from './testkit.js'

const tick = () => new Promise<void>((r) => queueMicrotask(r))

beforeAll(() => defineSnowflakeAgentChat())
afterEach(() => {
  document.body.innerHTML = ''
})

function create(attrs: Record<string, string> = {}): SnowflakeAgentChatElement {
  const el = document.createElement('snowflake-agent-chat') as SnowflakeAgentChatElement
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
  return el
}

describe('<snowflake-agent-chat>', () => {
  it('registers once, under a custom tag too', () => {
    defineSnowflakeAgentChat()
    expect(customElements.get('snowflake-agent-chat')).toBe(SnowflakeAgentChatElement)
    defineSnowflakeAgentChat('acme-agent-chat')
    expect(customElements.get('acme-agent-chat')).toBeDefined()
  })

  it('mounts from attributes and passes properties through', async () => {
    const el = create({ 'edge-url': EDGE, agent: 'DB.S.A', 'allowed-actions': 'setFilter, custom:open-order', theme: 'dark' })
    el.tokenProvider = () => 'jwt'
    el.context = { region: 'West' }
    document.body.appendChild(el)
    await tick()
    expect(el.style.display).toBe('block')
    const f = fakeFrame(el.handle!.iframe)
    expect(el.querySelectorAll('iframe')).toHaveLength(1)
    expect((await f.hello()).data).toMatchObject({
      agent: 'DB.S.A',
      allowedActions: ['setFilter', 'custom:open-order'],
      theme: 'dark',
      context: { region: 'West' },
      hasTokenProvider: true,
    })
    expect((await f.ask('getToken')).data).toEqual({ token: 'jwt' })
    expect(el.tokenProvider).toBeTypeOf('function')
    expect(el.context).toEqual({ region: 'West' })
  })

  it('waits for edge-url', async () => {
    const el = create()
    document.body.appendChild(el)
    await tick()
    expect(el.handle).toBeNull()
    el.setAttribute('edge-url', EDGE)
    await tick()
    expect(el.handle).not.toBeNull()
  })

  it('re-dispatches embed events as CustomEvents', async () => {
    const el = create({ 'edge-url': EDGE, 'allowed-actions': 'setFilter' })
    const ready = vi.fn()
    const action = vi.fn()
    el.addEventListener('snowflake-agent:ready', ready)
    el.addEventListener('snowflake-agent:action', (e) => action((e as CustomEvent).detail))
    el.actionHandler = () => ({ ok: true })
    document.body.appendChild(el)
    await tick()
    const f = fakeFrame(el.handle!.iframe)
    await f.hello()
    expect(ready).toHaveBeenCalled()
    await f.ask('action', { action: { kind: 'setFilter', field: 'REGION', op: 'clear' } })
    expect(action).toHaveBeenCalledWith({ action: { kind: 'setFilter', field: 'REGION', op: 'clear' }, result: { ok: true } })
    expect(el.actionHandler).toBeTypeOf('function')
  })

  it('reports a missing action handler', async () => {
    const el = create({ 'edge-url': EDGE, 'allowed-actions': 'navigate' })
    document.body.appendChild(el)
    await tick()
    const f = fakeFrame(el.handle!.iframe)
    await f.hello()
    expect((await f.ask('action', { action: { kind: 'navigate', path: '/x' } })).data).toMatchObject({ ok: false, message: expect.stringContaining('no action handler') })
  })

  it('updates agent, theme and context in place but remounts for edge-url, actions, microphone and token provider', async () => {
    const el = create({ 'edge-url': EDGE, agent: 'DB.S.A' })
    document.body.appendChild(el)
    await tick()
    const first = el.handle!
    const f = fakeFrame(first.iframe)
    await f.hello()
    el.setAttribute('agent', 'DB.S.B')
    el.setAttribute('theme', 'light')
    el.setAttribute('theme', 'light')
    el.context = { n: 1 }
    expect(el.handle).toBe(first)
    expect(f.posted.slice(1).map((m) => [m.type, m.data])).toEqual([
      ['setAgent', 'DB.S.B'],
      ['setTheme', 'light'],
      ['setContext', { n: 1 }],
    ])
    for (const change of [
      () => el.setAttribute('allowed-actions', 'openUrl'),
      () => el.setAttribute('allow-microphone', ''),
      () => (el.tokenProvider = () => 't'),
      () => el.setAttribute('edge-url', 'https://other.example.com'),
    ]) {
      const before = el.handle
      change()
      await tick()
      expect(el.handle).not.toBe(before)
    }
    expect(el.querySelectorAll('iframe')).toHaveLength(1)
    el.tokenProvider = el.tokenProvider // same presence: no remount
    const same = el.handle
    await tick()
    expect(el.handle).toBe(same)
  })

  it('coalesces changes into one mount and tears down on disconnect', async () => {
    const el = create({ 'edge-url': EDGE })
    document.body.appendChild(el)
    el.setAttribute('allowed-actions', 'setFilter')
    el.setAttribute('allow-microphone', '')
    await tick()
    expect(el.querySelectorAll('iframe')).toHaveLength(1)
    el.remove()
    expect(el.handle).toBeNull()
    expect(el.querySelectorAll('iframe')).toHaveLength(0)
    el.setAttribute('agent', 'DB.S.X') // disconnected: ignored
    expect(el.handle).toBeNull()
  })

  it('emits an error event for a bad edge-url', async () => {
    const el = create({ 'edge-url': 'http://edge.example.com' })
    const err = vi.fn()
    el.addEventListener('snowflake-agent:error', (e) => err((e as CustomEvent).detail))
    document.body.appendChild(el)
    await tick()
    expect(el.handle).toBeNull()
    expect(err).toHaveBeenCalledWith({ message: expect.stringContaining('https') })
  })
})
