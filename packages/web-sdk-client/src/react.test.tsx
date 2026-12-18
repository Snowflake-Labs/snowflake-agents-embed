// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SnowflakeAgentChat, type SnowflakeAgentChatProps } from './react.js'
import { EDGE, fakeFrame, type FakeFrame } from './testkit.js'

afterEach(cleanup)

function frameIn(container: HTMLElement): FakeFrame {
  const iframe = container.querySelector('iframe')
  if (!iframe) throw new Error('no iframe')
  return fakeFrame(iframe)
}

describe('<SnowflakeAgentChat>', () => {
  it('mounts the iframe and wires callbacks through refs', async () => {
    const onReady = vi.fn()
    const onAction = vi.fn(() => ({ ok: true, message: 'one' }))
    const props: SnowflakeAgentChatProps = { edgeUrl: EDGE, agent: 'DB.S.A', allowedActions: ['setFilter'], getToken: () => 'jwt', onReady, onAction, className: 'chat', style: { height: 400 } }
    const { container, rerender } = render(<SnowflakeAgentChat {...props} />)
    const div = container.firstElementChild as HTMLDivElement
    expect(div.className).toBe('chat')
    expect(div.style.height).toBe('400px')
    const f = frameIn(container)
    await act(async () => void (await f.hello()))
    expect(onReady).toHaveBeenCalledWith({ agent: 'DB.S.A' })
    expect((await f.ask('getToken')).data).toEqual({ token: 'jwt' })

    // A new callback identity is used without remounting.
    const onAction2 = vi.fn(() => ({ ok: true, message: 'two' }))
    rerender(<SnowflakeAgentChat {...props} onAction={onAction2} />)
    expect(container.querySelector('iframe')).toBe(f.iframe)
    expect((await f.ask('action', { action: { kind: 'setFilter', field: 'R', op: 'clear' } })).data).toEqual({ ok: true, message: 'two' })
    expect(onAction).not.toHaveBeenCalled()
  })

  it('pushes agent, theme and context changes in place', async () => {
    const props: SnowflakeAgentChatProps = { edgeUrl: EDGE, agent: 'DB.S.A', theme: 'light', context: { region: 'West' } }
    const { container, rerender } = render(<SnowflakeAgentChat {...props} />)
    const f = frameIn(container)
    await act(async () => void (await f.hello()))
    const n = f.posted.length
    rerender(<SnowflakeAgentChat {...props} context={{ region: 'West' }} />)
    expect(f.posted.length).toBe(n) // same context by value: no push
    rerender(<SnowflakeAgentChat {...props} agent="DB.S.B" theme="dark" context={{ region: 'East' }} />)
    expect(container.querySelector('iframe')).toBe(f.iframe)
    expect(f.posted.slice(n).map((m) => [m.type, m.data])).toEqual(
      expect.arrayContaining([
        ['setAgent', 'DB.S.B'],
        ['setTheme', 'dark'],
        ['setContext', { region: 'East' }],
      ]),
    )
  })

  it('remounts when the edge or allowed actions change and destroys on unmount', () => {
    const { container, rerender, unmount } = render(<SnowflakeAgentChat edgeUrl={EDGE} />)
    const first = container.querySelector('iframe')
    rerender(<SnowflakeAgentChat edgeUrl={EDGE} allowedActions={['openUrl']} />)
    const second = container.querySelector('iframe')
    expect(second).not.toBe(first)
    expect(container.querySelectorAll('iframe')).toHaveLength(1)
    unmount()
    expect(container.querySelector('iframe')).toBeNull()
  })

  it('forwards embed events', async () => {
    const cb = { onError: vi.fn(), onAuthError: vi.fn(), onThreadChange: vi.fn(), onAgentChange: vi.fn() }
    const { container } = render(<SnowflakeAgentChat edgeUrl={EDGE} allowedActions={['navigate']} {...cb} />)
    const f = frameIn(container)
    await act(async () => void (await f.hello()))
    await f.ask('event', { type: 'error', message: 'e' })
    await f.ask('event', { type: 'authError', message: 'a' })
    await f.ask('event', { type: 'threadChange', threadId: 't' })
    await f.ask('event', { type: 'agentChange', agent: 'DB.S.Z' })
    expect(cb.onError).toHaveBeenCalledWith({ message: 'e' })
    expect(cb.onAuthError).toHaveBeenCalledWith({ message: 'a' })
    expect(cb.onThreadChange).toHaveBeenCalledWith({ threadId: 't' })
    expect(cb.onAgentChange).toHaveBeenCalledWith({ agent: 'DB.S.Z' })
    expect((await f.ask('action', { action: { kind: 'navigate', path: '/' } })).data).toMatchObject({ ok: false, message: expect.stringContaining('no action handler') })
  })
})
