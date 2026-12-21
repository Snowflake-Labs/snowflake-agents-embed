import { afterEach, describe, expect, it, vi } from 'vitest'
import { getForge, setForge } from './forge.js'
import { fakeForge } from '../test/fakeForge.js'

const bridge = vi.hoisted(() => ({
  view: { getContext: vi.fn(async () => ({ extension: { type: 'jira:globalPage' } })), theme: { enable: vi.fn(async () => {}) }, submit: vi.fn(async () => {}) },
  invokeRemote: vi.fn(async () => ({ status: 200, headers: {}, body: { session: 's' } })),
  requestJira: vi.fn(async () => Response.json({})),
  router: { open: vi.fn(async () => {}), navigate: vi.fn(async () => {}) },
}))
vi.mock('@forge/bridge', () => bridge)

afterEach(() => {
  setForge(null)
  vi.unstubAllEnvs()
  delete window.__fakeForge
})

describe('getForge', () => {
  it('uses window.__fakeForge only in a harness build', async () => {
    const fake = fakeForge()
    window.__fakeForge = fake
    vi.stubEnv('VITE_ALLOW_FAKE_FORGE', '1')
    expect(await getForge()).toBe(fake)
    setForge(null)
    vi.stubEnv('VITE_ALLOW_FAKE_FORGE', '')
    expect(await getForge()).not.toBe(fake)
  })

  it('maps the real bridge', async () => {
    const forge = await getForge()
    expect(await forge.invokeRemote('/session/forge')).toEqual({ status: 200, body: { session: 's' } })
    expect(bridge.invokeRemote).toHaveBeenCalledWith({ path: '/session/forge', method: 'POST' })
    await forge.invokeRemote('/session/forge', { surface: 'portal' })
    expect(bridge.invokeRemote).toHaveBeenLastCalledWith({ path: '/session/forge', method: 'POST', body: { surface: 'portal' } })
    await forge.requestJira('/rest/api/3/issue', { method: 'POST', body: '{}' })
    expect(bridge.requestJira).toHaveBeenCalledWith('/rest/api/3/issue', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: '{}',
    })
    await forge.requestJira('/rest/api/3/myself')
    expect(bridge.requestJira).toHaveBeenLastCalledWith('/rest/api/3/myself', { method: 'GET', headers: { Accept: 'application/json' } })
    await forge.open('/browse/A-1')
    await forge.navigate('/issues/')
    await forge.enableTheme()
    await forge.submit({ jql: 'x' })
    expect(bridge.view.submit).toHaveBeenCalledWith({ jql: 'x' })
    expect(await forge.getContext()).toEqual({ extension: { type: 'jira:globalPage' } })
    expect(bridge.router.open).toHaveBeenCalledWith('/browse/A-1')
    expect(bridge.router.navigate).toHaveBeenCalledWith('/issues/')
    expect(bridge.view.theme.enable).toHaveBeenCalled()
  })
})
