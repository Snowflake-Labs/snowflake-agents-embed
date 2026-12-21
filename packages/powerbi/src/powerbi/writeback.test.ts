import { describe, expect, it } from 'vitest'
import { installFakeVisual } from '../test/fakeVisualHost.js'
import { getVisualState, patchVisualState } from './visualState.js'
import { powerBiRegistration as reg } from './writeback.js'
import type { PowerBiAction } from './writeback.js'

const run = (a: Partial<PowerBiAction> & { action: PowerBiAction['action'] }) => reg.execute(a as PowerBiAction)
/** Resolve the post-apply wait by simulating the next update. */
const landUpdate = () => setTimeout(() => patchVisualState({ updateSeq: getVisualState().updateSeq + 1 }), 5)

describe('powerbi write-back', () => {
  it('applyFilter matches case-insensitively and replaces the old filter', async () => {
    const { host } = installFakeVisual()
    landUpdate()
    const msg = await run({ action: 'applyFilter', field: 'region', values: ['west'] })
    expect(msg).toContain('Filtered Region to West')
    landUpdate()
    await run({ action: 'applyFilter', field: 'Region', values: ['East'] })
    const calls = host.applyJsonFilter.mock.calls as any[]
    expect(calls[0][0]).toMatchObject([{ filterType: 1, operator: 'In', values: ['West'], target: { table: 'Sales', column: 'Region' } }])
    expect(calls[0][3]).toBe(0)
    expect(calls[1][0]).toMatchObject([{ values: ['East'] }])
    expect(calls[1][0]).toHaveLength(1)
  })

  it('a parameter change keeps the filter this visual applied', async () => {
    const { host } = installFakeVisual()
    landUpdate()
    await run({ action: 'applyFilter', field: 'Region', values: ['West'] })
    landUpdate()
    expect(await run({ action: 'changeParameter', parameter: 'Growth Rate', value: '0.07' })).toBe('Set Growth Rate to 0.07.')
    const last = (host.applyJsonFilter.mock.calls as any[]).at(-1)
    expect(last[0].map((f: any) => f.target.column)).toEqual(['Region', 'Growth Rate'])
    expect((await run({ action: 'clearFilter', field: 'Region' }))).toBe('Cleared the Region filter.')
    expect((host.applyJsonFilter.mock.calls as any[]).at(-1)[0].map((f: any) => f.target.column)).toEqual(['Growth Rate'])
  })

  it('applyFilter lists valid values on a miss', async () => {
    installFakeVisual()
    await expect(run({ action: 'applyFilter', field: 'Region', values: ['North'] })).rejects.toThrow(/Valid values: West, East/)
  })

  it('applyFilter range builds an advanced filter', async () => {
    const { host } = installFakeVisual()
    landUpdate()
    await run({ action: 'applyFilter', field: 'Order Date', range: { min: '2021-02-01' } })
    expect((host.applyJsonFilter.mock.calls as any[])[0][0]).toMatchObject([{ filterType: 0, conditions: [{ operator: 'GreaterThanOrEqual' }] }])
  })

  it('rejects measures and unbound fields', async () => {
    installFakeVisual()
    await expect(run({ action: 'applyFilter', field: 'Revenue', values: ['1'] })).rejects.toThrow(/measure/)
    await expect(run({ action: 'applyFilter', field: 'Nope', values: ['1'] })).rejects.toThrow(/not bound to the Fields role/)
  })

  it('clearFilter removes the filter', async () => {
    const { host } = installFakeVisual()
    expect(await run({ action: 'clearFilter', field: 'Region' })).toBe('Cleared the Region filter.')
    expect((host.applyJsonFilter.mock.calls as any[])[0][3]).toBe(1)
  })

  it('selectMarks selects matching rows', async () => {
    const { selection } = installFakeVisual()
    expect(await run({ action: 'selectMarks', field: 'Region', values: ['West'] })).toBe('Selected 2 marks in Region.')
    expect((selection.select.mock.calls as any[])[0][0]).toHaveLength(2)
  })

  it('changeParameter needs the Parameters role', async () => {
    installFakeVisual()
    await expect(run({ action: 'changeParameter', parameter: 'Region', value: 'West' })).rejects.toThrow(/Parameters role/)
  })

  it('changeParameter applies a coerced single value', async () => {
    const { host } = installFakeVisual()
    landUpdate()
    const msg = await run({ action: 'changeParameter', parameter: 'Growth Rate', value: '0.07' })
    expect(msg).toContain('Set Growth Rate to 0.07')
    expect((host.applyJsonFilter.mock.calls as any[])[0][0][0].values).toEqual([0.07])
  })

  it('openUrl allows only https', async () => {
    const { host } = installFakeVisual()
    await expect(run({ action: 'openUrl', url: 'http://x.com' })).rejects.toThrow(/https/)
    await run({ action: 'openUrl', url: 'https://example.com/a' })
    expect(host.launchUrl).toHaveBeenCalledWith('https://example.com/a')
  })

  it('openUrl is refused on mobile', async () => {
    const { host } = installFakeVisual()
    patchVisualState({ view: { isMobile: true } })
    await expect(run({ action: 'openUrl', url: 'https://example.com/a' })).rejects.toThrow(/not available/)
    expect(host.launchUrl).not.toHaveBeenCalled()
  })

  it('normalize validates ranges', () => {
    const n = reg.normalize!
    expect(n({ field: 'd', range: { min: 'bad' } }, 'applyFilter')).toMatch(/range bounds/)
    expect(n({ field: 'd', range: {} }, 'applyFilter')).toMatch(/min or max/)
    expect(n({ field: 'd', range: { min: '2021-01-01', max: 5 } }, 'applyFilter')).toMatch(/both/)
    expect(n({ field: 'd', value: 'x' }, 'applyFilter')).toMatchObject({ values: ['x'] })
  })

  it('author kinds follow settings', () => {
    installFakeVisual({ writeback: { applyFilter: false, clearFilter: false, selectMarks: true, changeParameter: false, openUrl: false } })
    expect(reg.authorKinds!()).toEqual(['selectMarks'])
  })
})

describe('powerbi auto-apply', () => {
  it('auto-applies only report interactions: openUrl and every other kind wait for a click', () => {
    expect(reg.autoApplyKinds).not.toContain('openUrl')
    expect([...(reg.autoApplyKinds ?? [])].sort()).toEqual(['applyFilter', 'changeParameter', 'clearFilter', 'selectMarks'])
  })
})
