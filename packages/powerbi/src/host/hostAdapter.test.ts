import { describe, expect, it } from 'vitest'
import { setConfig } from '../config.js'
import { installFakeVisual } from '../test/fakeVisualHost.js'
import { powerBiHostAdapter as a, setPowerBiOnUnauthorized } from './hostAdapter.js'

describe('powerBiHostAdapter', () => {
  it('sends the edge session in entra-sso mode', () => {
    setConfig({ authMode: 'entra-sso' })
    expect(a.baseUrl()).toBe('https://edge.test')
    expect(a.headers('tok')).toMatchObject({ 'X-Edge-Session': 'tok' })
    expect(a.headers()).not.toHaveProperty('X-Edge-Session')
  })

  it('sends the shared secret in shared-secret mode', () => {
    setConfig({ authMode: 'shared-secret', sharedSecret: 'sec' })
    const h = a.headers('ignored', { 'X-Extra': '1' })
    expect(h).toMatchObject({ 'X-Agents-Session': 'sec', 'X-Extra': '1' })
    expect(h).not.toHaveProperty('X-Edge-Session')
  })

  it('opens only https links through the host', () => {
    const { host } = installFakeVisual()
    a.openExternalUrl!('http://x.com')
    a.openExternalUrl!('https://x.com')
    expect(host.launchUrl).toHaveBeenCalledTimes(1)
  })

  it('delegates 401 handling and renders only powerbi-action fences', async () => {
    expect(await a.onUnauthorized!()).toBeNull()
    setPowerBiOnUnauthorized(async () => 'new')
    expect(await a.onUnauthorized!()).toBe('new')
    expect(a.renderMessageExtension!({ language: 'ts', text: '' })).toBeNull()
    expect(a.renderMessageExtension!({ language: 'powerbi-action', text: '{}' })).not.toBeNull()
  })
})
