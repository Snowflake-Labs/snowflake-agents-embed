// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { DEFAULT_CEILING, parseWritebackFence, resetCachedCeiling, setCachedCeiling } from '@snowflake-agents-embed/chat-core/writeback'
import { fakeBridge } from '../test/fakeBridge.js'
import { setBridge } from '../host/bridge.js'
import { resetEmbedState, setEmbedState } from '../host/state.js'
import { execute, isRelativePath, normalize, renderWebExtension, toWebAction, webRegistration } from './actions.js'

// Auto-run dedupe is keyed by fence text for 30 s, so each render test uses its own text.
afterEach(() => {
  setBridge(null)
  resetEmbedState()
  resetCachedCeiling()
})

const allow = (kinds: string[], page = kinds) => {
  setCachedCeiling({ ...DEFAULT_CEILING, allowWriteback: true, writebackKinds: kinds })
  setEmbedState({ allowedActions: page })
}

describe('normalize', () => {
  it('navigate takes same-site paths only', () => {
    expect(normalize({ path: '/orders/1' }, 'navigate')).toEqual({ action: 'navigate', path: '/orders/1' })
    for (const p of ['//evil.example', 'https://evil.example', '/a\\b', 'javascript:alert(1)', '', 5]) expect(isRelativePath(p)).toBe(false)
    expect(isRelativePath('?tab=2')).toBe(true)
    expect(normalize({ path: '//x' }, 'navigate')).toMatch(/relative path/)
  })

  it('openUrl takes https without credentials', () => {
    expect(normalize({ url: 'https://example.com/a' }, 'openUrl')).toEqual({ action: 'openUrl', url: 'https://example.com/a' })
    for (const url of ['http://example.com', 'https://u:p@example.com', 'not a url', 7]) expect(normalize({ url }, 'openUrl')).toMatch(/https/)
  })

  it('setFilter checks field, op and value shape', () => {
    expect(normalize({ field: ' Region ', value: 'West' }, 'setFilter')).toEqual({ action: 'setFilter', field: 'Region', op: 'eq', value: 'West' })
    expect(normalize({ field: 'Region', op: 'in', value: ['West', 'East'] }, 'setFilter')).toMatchObject({ value: ['West', 'East'] })
    expect(normalize({ field: 'Sales', op: 'range', value: [10, null] }, 'setFilter')).toMatchObject({ op: 'range' })
    expect(normalize({ field: 'Region', op: 'clear', value: 'ignored' }, 'setFilter')).toEqual({ action: 'setFilter', field: 'Region', op: 'clear' })
    expect(normalize({ value: 1 }, 'setFilter')).toMatch(/field/)
    expect(normalize({ field: 'a', op: 'like' }, 'setFilter')).toMatch(/op must be/)
    expect(normalize({ field: 'a', value: { x: 1 } }, 'setFilter')).toMatch(/eq needs/)
    expect(normalize({ field: 'a', op: 'in', value: [] }, 'setFilter')).toMatch(/in needs/)
    expect(normalize({ field: 'a', op: 'range', value: [null, null] }, 'setFilter')).toMatch(/range needs/)
    expect(normalize({ field: 'a', value: Infinity }, 'setFilter')).toMatch(/eq needs/)
  })

  it('custom kinds carry a capped JSON payload', () => {
    expect(normalize({ payload: { id: 7 } }, 'custom:open-order')).toEqual({ action: 'custom:open-order', payload: { id: 7 } })
    expect(normalize({}, 'custom:open-order')).toEqual({ action: 'custom:open-order', payload: null })
    expect(normalize({ payload: 'x'.repeat(5000) }, 'custom:open-order')).toMatch(/larger than/)
    expect(normalize({}, 'deleteEverything')).toMatch(/Unsupported/)
  })

  it('toWebAction renames action to kind', () => {
    expect(toWebAction({ action: 'navigate', path: '/a' })).toEqual({ kind: 'navigate', path: '/a' })
  })
})

describe('fence gating', () => {
  it('is default-deny and needs both the ceiling and the page', () => {
    const fence = '{"action":"setFilter","field":"Region","value":"West"}'
    const parse = () => parseWritebackFence(fence, webRegistration, { ...DEFAULT_CEILING, allowWriteback: true, writebackKinds: ['setFilter'] }, webRegistration.authorKinds!())
    expect(parse().ok).toBe(false)
    setEmbedState({ allowedActions: ['setFilter'] })
    expect(parse().ok).toBe(true)
  })

  it('a custom kind exists only once the page lists it', () => {
    expect(webRegistration.kinds).not.toContain('custom:open-order')
    setEmbedState({ allowedActions: ['custom:open-order'] })
    expect(webRegistration.kinds).toContain('custom:open-order')
    expect(webRegistration.autoApplyKinds).toContain('custom:open-order')
  })
})

describe('execute', () => {
  it('sends the action to the page and shows its message', async () => {
    const { request } = fakeBridge({ action: () => ({ ok: true, message: 'Filtered to West' }) })
    expect(await execute({ action: 'setFilter', field: 'Region', op: 'eq', value: 'West' })).toBe('Filtered to West')
    expect(request).toHaveBeenCalledWith('action', { action: { kind: 'setFilter', field: 'Region', op: 'eq', value: 'West' } })
  })

  it('maps ok:false to an error and no reply to Done', async () => {
    fakeBridge({ action: () => ({ ok: false, message: 'No such field' }) })
    await expect(execute({ action: 'navigate', path: '/' })).rejects.toThrow('No such field')
    fakeBridge({ action: () => ({ ok: false }) })
    await expect(execute({ action: 'navigate', path: '/' })).rejects.toThrow('did not apply')
    fakeBridge({ action: () => undefined })
    expect(await execute({ action: 'navigate', path: '/' })).toBe('Done.')
  })
})

describe('renderWebExtension', () => {
  it('ignores other fence languages', () => {
    expect(renderWebExtension({ language: 'json', text: '{}' })).toBeNull()
  })

  it('auto-runs an allowed action once', async () => {
    allow(['setFilter'])
    const { request } = fakeBridge({ action: () => ({ ok: true, message: 'Applied' }) })
    const text = '{"action":"setFilter","field":"Region","value":"West"}'
    const { rerender } = render(<>{renderWebExtension({ language: 'web-action', text, autoApplyScope: 'turn-1' })}</>)
    await screen.findByText('Applied')
    rerender(<>{renderWebExtension({ language: 'web-action', text, autoApplyScope: 'turn-1' })}</>)
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1))
  })

  it('does not auto-run outside a live answer (history)', async () => {
    allow(['setFilter'])
    const { request } = fakeBridge({ action: () => ({ ok: true, message: 'Applied' }) })
    render(<>{renderWebExtension({ language: 'web-action', text: '{"action":"setFilter","field":"Region","value":"West"}' })}</>)
    expect(await screen.findByText('Confirm')).toBeTruthy()
    expect(request).not.toHaveBeenCalled()
  })

  it('openUrl never auto-runs, even in a live answer: it waits for Confirm', async () => {
    allow(['openUrl'])
    const { request } = fakeBridge({ action: () => ({ ok: true, message: 'Opened' }) })
    expect(webRegistration.autoApplyKinds).not.toContain('openUrl')
    render(<>{renderWebExtension({ language: 'web-action', text: '{"action":"openUrl","url":"https://example.com/a"}', autoApplyScope: 'turn-2' })}</>)
    fireEvent.click(await screen.findByText('Confirm'))
    await screen.findByText('Opened')
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('shows why a disallowed action did not run', () => {
    allow(['setFilter'], ['openUrl'])
    const { request } = fakeBridge()
    render(<>{renderWebExtension({ language: 'web-action', text: '{"action":"setFilter","field":"a","value":1}' })}</>)
    expect(screen.getByText(/not allowed/)).toBeTruthy()
    expect(request).not.toHaveBeenCalled()
  })
})
