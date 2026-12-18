import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeSigma, column, variable } from '../test/fakeSigmaClient'
import { getClient, getState, startBridge, subscribeState } from './state'

let teardown: (() => void) | undefined
afterEach(() => {
  teardown?.()
  teardown = undefined
})

describe('startBridge', () => {
  it('seeds state from the current config and the sigma environment', () => {
    const fake = createFakeSigma({ env: 'editor', config: { agent: 'DB.S.A' } })
    teardown = startBridge(fake.client)
    expect(getState().env).toBe('editor')
    expect(getState().config.agent).toBe('DB.S.A')
    expect(getClient()).toBe(fake.client)
  })

  it('binds the source element and follows its columns and data', async () => {
    const fake = createFakeSigma({ config: { source: 'el-1' } })
    fake.setColumns([column('c1', 'Region')])
    teardown = startBridge(fake.client)
    await vi.waitFor(() => expect(getState().columns.map((c) => c.name)).toEqual(['Region']))

    fake.setColumns([column('c1', 'Region'), column('c2', 'Sales', 'number')])
    expect(getState().columns).toHaveLength(2)
    fake.setData({ c1: ['West'], c2: [1] })
    expect(getState().data).toEqual({ c1: ['West'], c2: [1] })
  })

  it('calls the element APIs with the bound element ID, not the option name', async () => {
    const fake = createFakeSigma({ config: { source: 'zHVSax06-T' } })
    fake.setColumns([column('c1', 'Region')])
    teardown = startBridge(fake.client)
    await vi.waitFor(() => expect(getState().columns).toHaveLength(1))
    expect(new Set(fake.elementIds)).toEqual(new Set(['zHVSax06-T']))

    fake.setConfig({ source: 'el-2' })
    expect(fake.elementIds.at(-1)).toBe('el-2')
  })

  it('unbinds the source and clears its data when the author removes it, and rebinds when it returns', () => {
    const fake = createFakeSigma({ config: { source: 'el-1' } })
    teardown = startBridge(fake.client)
    fake.setData({ c1: ['West'] })
    const bound = fake.listenerCount()

    fake.setConfig({})
    expect(getState().data).toEqual({})
    expect(getState().columns).toEqual([])
    expect(fake.listenerCount()).toBeLessThan(bound)

    fake.setConfig({ source: 'el-2' })
    fake.setData({ c1: ['East'] })
    expect(getState().data).toEqual({ c1: ['East'] })
  })

  it('ignores a column fetch that resolves after the source changed', async () => {
    const fake = createFakeSigma({ config: { source: 'el-1' } })
    let resolveOld!: (cols: Record<string, unknown>) => void
    const get = vi.fn((id: string) => id === 'el-1'
      ? new Promise<Record<string, unknown>>((r) => { resolveOld = r })
      : Promise.resolve({ c2: column('c2', 'Sales') }))
    ;(fake.client.elements as { getElementColumns: unknown }).getElementColumns = get
    teardown = startBridge(fake.client)
    fake.setConfig({ source: 'el-2' })
    await vi.waitFor(() => expect(getState().columns.map((c) => c.name)).toEqual(['Sales']))
    resolveOld({ c1: column('c1', 'Stale') })
    await Promise.resolve()
    await Promise.resolve()
    expect(getState().columns.map((c) => c.name)).toEqual(['Sales'])
  })

  it('does not rebind the source when an unrelated config key changes', () => {
    const fake = createFakeSigma({ config: { source: 'el-1' } })
    teardown = startBridge(fake.client)
    const before = fake.listenerCount()
    fake.setConfig({ source: 'el-1', notes: 'hi' })
    expect(fake.listenerCount()).toBe(before)
    expect(getState().config.notes).toBe('hi')
  })

  it('tolerates a null config and null element payloads', () => {
    const fake = createFakeSigma({ config: { source: 'el-1' } })
    teardown = startBridge(fake.client)
    fake.setData(null as unknown as Record<string, unknown[]>)
    expect(getState().data).toEqual({})
    fake.setConfig(null as unknown as Record<string, unknown>)
    expect(getState().config).toEqual({})
  })

  it('tracks a bound control variable and its updates, and drops it when unbound', () => {
    const fake = createFakeSigma({ config: { control1: 'Region' } })
    fake.setVariableValue('control1', variable('Region', 'text', 'West'))
    teardown = startBridge(fake.client)
    expect(getState().variables.control1?.name).toBe('Region')

    fake.setVariableValue('control1', variable('Region', 'text', 'East'))
    expect(getState().variables.control1?.defaultValue?.value).toBe('East')

    fake.setConfig({})
    expect(getState().variables.control1).toBeUndefined()
    fake.setVariableValue('control1', variable('Region', 'text', 'North'))
    expect(getState().variables.control1).toBeUndefined()
  })

  it('binds a variable that appears after the first config', () => {
    const fake = createFakeSigma()
    teardown = startBridge(fake.client)
    fake.setConfig({ control2: 'Year' })
    fake.setVariableValue('control2', variable('Year', 'number', 2024))
    expect(getState().variables.control2?.defaultValue?.value).toBe(2024)
  })

  it('notifies subscribers and stops after unsubscribe', () => {
    const fake = createFakeSigma()
    teardown = startBridge(fake.client)
    const fn = vi.fn()
    const off = subscribeState(fn)
    fake.setConfig({ notes: 'a' })
    expect(fn).toHaveBeenCalled()
    fn.mockClear()
    off()
    fake.setConfig({ notes: 'b' })
    expect(fn).not.toHaveBeenCalled()
  })

  it('teardown releases every SDK subscription and resets state', () => {
    const fake = createFakeSigma({ config: { source: 'el-1', control1: 'Region' } })
    teardown = startBridge(fake.client)
    expect(fake.listenerCount()).toBeGreaterThan(0)
    teardown()
    teardown = undefined
    expect(fake.listenerCount()).toBe(0)
    expect(getClient()).toBeUndefined()
    expect(getState().config).toEqual({})
  })

  it('ignores a column fetch that resolves after teardown', async () => {
    const fake = createFakeSigma({ config: { source: 'el-1' } })
    fake.setColumns([column('c1', 'Region')])
    startBridge(fake.client)()
    await Promise.resolve()
    await Promise.resolve()
    expect(getState().columns).toEqual([])
  })
})

describe('debug', () => {
  afterEach(() => {
    localStorage.removeItem('sigmaDebug')
    vi.restoreAllMocks()
  })

  it('is silent unless sigmaDebug is set', () => {
    const spy = vi.spyOn(console, 'debug').mockImplementation(() => {})
    const fake = createFakeSigma({ config: { source: 'el-1', control1: 'id-1' } })
    fake.setVariableValue('control1', variable('Region', 'text', 'West'))
    teardown = startBridge(fake.client)
    expect(spy).not.toHaveBeenCalled()
  })

  it('logs IDs and shapes only, never control values or config values', () => {
    localStorage.setItem('sigmaDebug', '1')
    const spy = vi.spyOn(console, 'debug').mockImplementation(() => {})
    const fake = createFakeSigma({ config: { source: 'el-1', control1: 'id-1', notes: 'secret-note' } })
    fake.setVariableValue('control1', variable('Region', 'text', 'secret-west'))
    teardown = startBridge(fake.client)
    fake.setVariableValue('control1', variable('Region', 'text-list', ['secret-east']))
    const logged = JSON.stringify(spy.mock.calls)
    expect(logged).toContain('id-1')
    expect(logged).toContain('text:string')
    expect(logged).toContain('text-list:array(1)')
    expect(logged).not.toMatch(/secret-/)
  })
})
